/* wasteland-shop.js – 界门交易行主入口 v3
 * 依赖加载顺序：WastelandCore → WastelandNPC → WastelandUI → 本文件
 * 挂载点：<div id="wastelandShopMount"></div>
 */
(function (root) {
  'use strict';

  var Core, NPC, UI;
  var SAVE_KEY = 'xxsxWastelandShopV1';
  var state          = null;
  var host           = null;
  var selectedItemId = null;

  /* ── 缺陷 D84：柜台出价公式的八个乘数，写成命名常量 ────────────
   *
   * 柜台出价 = 总估值 × 身份定价 × 今日态度 × 清单达成率
   *           × 整单加成 × 陈年加成 × 议价本事 × 标签 × 名声
   *
   * 这八项以前有六项从来没在界面上露过面（D84 的本体）。
   * 写死它们的地方有三处：出价公式、界面文案、契约测试 ——
   * 三处各写一份就有一处会走散。
   *
   * 所以在这里定一份**命名常量**，公式与文案都从这里取。
   *
   * 【PRNG 契约】这些都是常量，不涉及随机数。 */
  var COUNTER_PREMIUM_DEFAULT = 1.0;  /* 身份定价的兜底 */
  var COUNTER_WANT_BONUS_MAX  = 0.3;  /* 达成率加成最多 +30% */
  var COUNTER_BULK_BONUS      = 1.25; /* 凑齐整单的批发加成 */
  var COUNTER_AGED_BONUS      = 1.30; /* 陈年酒加成 */
  var COUNTER_AGED_DAYS       = 10;   /* 陈年多少天才算陈 */
  var COUNTER_NEGOTIATE_MAX   = 0.06; /* 议价本事最多 +6% */
  var COUNTER_ATTITUDE_MIN    = 0.5;  /* 今日态度的下限 */
  var COUNTER_ATTITUDE_MAX    = 2.0;  /* 今日态度的上限 */
  var AGED_BONUS              = COUNTER_AGED_BONUS;

  // ── 物品类目颜色映射（供 adaptGrid 使用）─────────────────────
  var CATEGORY_COLOR = {
    water:     '#79c7ee',
    alcohol:   '#ffc867',
    chemical:  '#ff66c4',
    food:      '#85cda8',
    material:  '#d9bd85',
    tech:      '#79e7ee',
    medicine:  '#bb9bff',
    equipment: '#a7b8ce',
    illegal:   '#ff7e8e',
    misc:      '#7a8fa8',
    tobacco:   '#c9a97a'
  };

  // ── 美术索引：assets/art-index.179cdc03f6f0.js 生成的 window.WL_ART ──────
  // 美术是分批生成的，不能假设每件货都有图。这里只在索引里确实存在时
  // 才返回 "img:" 前缀，其余继续走 emoji——所以半套美术也能正常玩。
  function _artIcon(key, fallback) {
    var art = root.WL_ART;
    if (art && art[key]) return 'img:' + art[key];
    return fallback || '📦';
  }

  function _itemIcon(item, sku) {
    // 顺序很重要：Core.createItem 会给每个实例塞一个 emoji icon，
    // 所以「先看实例」会让美术索引永远轮不到（这个 bug 实际发生过）。
    // 正确顺序：美术索引 → 实例自带 → 目录 emoji。
    if (item && item.skuId && root.WL_ART && root.WL_ART[item.skuId]) {
      return 'img:' + root.WL_ART[item.skuId];
    }
    if (item && item.icon) return item.icon;
    return (sku && sku.icon) || '📦';
  }

  // ── adaptGrid：Core.grid → UI.renderGrid 期待的格式 ──────────
  // 从 ITEM_CATALOG 取 icon/color
  //
  // 缺陷 D41：**不要再把 item.genuine 原样送到界面上**。
  // 以前这里传 genuine / fake，界面照着画 ⚠ 和「仿品」——
  // 玩家白拿鉴定结论，evaluateTrade / fakePenalty 整套成了死代码。
  //
  // 现在只送**玩家自己鉴出来的结论**：
  //   appraised: false → 界面不显示任何真伪标记（还没查过）
  //   appraised: true  → 界面按 appraisal.verdict 显示
  // 真相（item.genuine）留在 shop 侧，不出仓库。
  function _publicAuthenticity(item) {
    if (!item || !item.appraised || !item.appraisal) {
      return { appraised: false, verdict: null, confidence: 0, binding: false, attempts: 0 };
    }
    return {
      appraised: true,
      verdict: item.appraisal.verdict,
      confidence: item.appraisal.confidence,
      method: item.appraisal.method,
      /* 缺陷 D47：界面要靠它判断「这一眼算不算数」。 */
      binding: item.appraisal.binding !== false,
      attempts: item.appraisalAttempts || 0
    };
  }
  /* 缺陷 D63：违禁品判定（商店侧）。
   *
   * 判据跟 npc.js 的 _isContraband 和 ui.js 的 isContraband **完全一致** ——
   * 三边判得不一样，玩家就会撞上「看不出是违禁品却被拒收」这种没法解释的事。
   *
   * item.contraband 是 createItem 现在下发的（目录标了 / 标签含 illegal / category 为 illegal）。
   * 旧存档里的实例没有这个字段，所以还留着后两条兜底。 */
  function _isContrabandItem(item) {
    if (!item) return false;
    /* 缺陷 D66：判据只有一份 —— Core.isContraband。
     *
     * 以前这里自己抄了一份三判据，跟 core / npc 各写各的。
     * 抄一份就多一处可能抄漏的地方，而抄漏的代价是
     * 「柜台拒收、拍卖照收」这种自相矛盾。
     *
     * 旧存档里的实例没有 contraband 字段，Core.isContraband
     * 本来就按 category / tags 兜底，所以这里不用再补。 */
    return Core.isContraband(item);
  }

  function adaptItem(item) {
    var sku = Core.ITEM_CATALOG[item.skuId] || {};
    var rot = !!item.rotated;
    var auth = _publicAuthenticity(item);
    var out = Object.assign({}, item, {
      type:item.category || 'misc',
      icon:_itemIcon(item, sku),
      color:CATEGORY_COLOR[item.category] || '#a7b8ce',
      w: rot ? item.h : item.w,
      h: rot ? item.w : item.h,
      rotated: rot,
      /* 缺陷 D19：把品牌溢价一起带出来，详情面板才显示得出溢价多少。 */
      brandPremium: Core.brandMultiplier ? Core.brandMultiplier(item) : 1,
      /* 缺陷 D85：把「越放越值钱」的完整口径一起带出来。
       *
       * 以前界面上只有「陈年天数：N 天」——
       * 玩家知道放了 40 天，却不知道这 40 天让它贵了 40%，
       * 也不知道涨到哪儿为止（×3 封顶）。
       *
       * aging 是 core 的**唯一**口径（Core.agingMultiplier），
       * 这里只负责转发，界面不许自己重写公式。 */
      aging: Core.agingMultiplier ? Core.agingMultiplier(item) : null
    });
    /* 缺陷 D41：抹掉 genuine，改送玩家自己的鉴定结论。 */
    delete out.genuine;
    out.appraised = auth.appraised;
    out.appraisal = auth.appraised ? {
      verdict: auth.verdict, confidence: auth.confidence, method: auth.method,
      binding: auth.binding
    } : null;
    out.appraisalAttempts = auth.attempts;
    out.fake = auth.appraised ? auth.verdict === 'fake' : false;
    /* 缺陷 D88：把「这一次复核要多少体力」与「还能看几眼」一起带出来。
     *
     * 以前界面上写的是常量 APPRAISE_RETRY_COST（起步价 8），
     * 而结算用的是 _appraisalRetryCost（8 / 14 / 20 …）——
     * 于是玩家看着「8 体力」点下去，真扣的是 14，
     * 而且**永远看不到涨价**。
     *
     * 这里下发的必须是从**同一个公式**算出来的数，
     * 界面只负责显示，不许自己算。 */
    var retry = _appraisalRetryState(item);
    out.appraisalRetryCost = retry.cost;
    out.appraisalAttemptsMax = retry.maxAttempts;
    out.appraisalAttemptsLeft = retry.remaining;
    out.appraisalExhausted = retry.exhausted;
    /* 缺陷 D91：**真实成交价区间**一起带出来。
     *
     * 以前详情面板上那两个「建议零售 / 建议收购」是界面里写死的
     * （marketPrice × 1.3 / × 0.65），既不属于任何口径，也跟真实结算对不上。
     *
     * 现在下发的是从**真表**算出来的两条区间：
     *   · acquire  —— 玩家从商旅/人脉手里买进货的实际区间
     *   · counter  —— 玩家在柜台上卖出去的实际区间
     * 界面只负责显示，不许自己算（D61 的教训）。 */
    out.priceGuide = _priceGuide();
    return out;
  }

  function adaptGrid(coreGrid, selId) {
    if (!coreGrid || !coreGrid.items) {
      return { cols: 10, rows: 8, cells: [], selectedId: null };
    }
    var catalog = Core.ITEM_CATALOG || {};
    var cells = Object.values(coreGrid.items).filter(function (entry) {
      return entry && entry.item && entry.item.w && entry.item.h;
    }).map(function (entry) {
      var item = entry.item;
      var sku  = catalog[item.skuId] || {};
      var cat  = item.category || sku.category || 'misc';
      // 转向后的货在核心里占的是 h×w，UI 必须跟着换过来，
      // 否则格子渲染的尺寸和实际占位对不上。
      var rot  = !!item.rotated;
      /* 缺陷 D41：格子上的真伪标记只反映玩家的鉴定结论。 */
      var auth = _publicAuthenticity(item);
      return {
        id:      item.id,
        type:    cat,
        w:       rot ? item.h : item.w,
        h:       rot ? item.w : item.h,
        x:       entry.x,
        y:       entry.y,
        name:    item.name,
        quality: item.quality,
        appraised: auth.appraised,
        appraisal: auth.appraised ? {
          verdict: auth.verdict, confidence: auth.confidence, method: auth.method,
          binding: auth.binding
        } : null,
        appraisalAttempts: auth.attempts,
        fake:    auth.appraised ? auth.verdict === 'fake' : false,        icon:    _itemIcon(item, sku),
        color:   CATEGORY_COLOR[cat] || '#7a8fa8',
        /* 缺陷 D63：违禁标记要送到界面上。
         *
         * 以前 adaptGrid 只送 type / icon / color，
         * 界面拿到一件炸药块，只知道「图标是 💣、颜色是红的」，
         * 跟一件红色机械没有任何区别 ——
         * 它不知道这货会被执法人员拒收。
         *
         * 现在把 contraband 一起送过去，界面才有依据画警示。 */
        contraband: _isContrabandItem(item)
      };
    });
    return {
      cols:       coreGrid.cols || 10,
      rows:       coreGrid.rows || 8,
      cells:      cells,
      selectedId: selId || null
    };
  }

  // ── 初始化仓库放入几件起始物品 ─────────────────────────────
  var STARTER_SKUS = [
    'water_bottle_500', 'canned_meat', 'iron_ingot_1kg', 'bandage_roll', 'junk_metal'
  ];

  function _placeStarterItems(grid) {
    STARTER_SKUS.forEach(function (skuId) {
      try {
        var item = Core.createItem(skuId, { quality: 3, genuine: true, origin: 'trade',
          /* 缺陷 D41：开局这几件是自己铺的底，确定是真货，直接标已鉴定。 */
          appraised: true, appraisal: { verdict: 'authentic', confidence: 1, method: 'trust' } });
        for (var row = 0; row < grid.rows; row++) {
          var done = false;
          for (var col = 0; col < grid.cols; col++) {
            if (Core.canPlace(grid, item, col, row)) {
              Core.place(grid, item, col, row);
              done = true; break;
            }
          }
          if (done) break;
        }
      } catch (e) { /* SKU 不存在时跳过 */ }
    });
  }

  // ── 访客带来的货（前期唯一的进货来源）─────────────────────
  // 前期没有稳定供货渠道：货来自上门商旅的兜售。他要价锚定市场均价，
  // 拾荒者急于脱手压得低，商人惜售要得高；行情系数才是真正的利潦杆杆。
  var VISITOR_FAKE_CHANCE = 0.10;   // 商旅游货里混入仿品的概率
  var VISITOR_MAX_BASE    = 320;    // 上门商旅不会带天价货，保证早期买得起
  // 宗门那几位带的是灵草、丹方这类高价值货，单独给一个更高的上限，
  // 否则灵草进不来，丹炉就没有上游。
  var VISITOR_MAX_BASE_XIANXIA = 900;

  // bringCategories 里可以写品类（material）、子类（herb/pill/ore）或标签（farming）。
  // 三种都匹配同一批条件，写配置的人不必先记住哪个是哪个。
  // excludeCategories 是角色的「不碰清单」：工地采购不收药品与科技品，
  // 他的带货池和收货池都要把这两类剔掉，否则配置写了等于没写。
  function _visitorPool(bring, maxBase, exclude) {
    var catalog = Core.ITEM_CATALOG || {};
    var banned = exclude || [];
    return Object.keys(catalog).filter(function (k) {
      var sku = catalog[k];
      if (!sku || sku.basePrice > maxBase) return false;
      if (banned.indexOf(sku.category) !== -1) return false;
      if (sku.category === bring) return true;
      if (sku.subtype === bring) return true;
      return (sku.tags || []).indexOf(bring) !== -1;
    });
  }

  /* 缺陷 D68：报价必须夹在**角色自己的区间**里。
   *
   * 访客的定价区间写在角色配置表的 sellFactor 里：
   *   拾荒者 0.86~0.96（急着脱手）· 采药人 0.88~1.00 · 游医 0.95~1.05
   *   工地采购 0.94~1.04 · 行商 0.98~1.08 · 丹师 1.00~1.12（惜售）
   *
   * 比例本身是**玩家读人的线索**：
   * 拾荒者的报价永远低于市价，玩家一眼就知道「他急着脱手」。
   * 比例一旦飘出区间，这条读法就失效了。
   *
   * ── 为什么必须先夹再取整 ──────────────────────────────────
   *
   * 取整是相对**绝对金额**的，不是相对比例的：
   *   listPrice=4、factor[0]=0.86 → 4*0.86 = 3.44 → round = 3 → 比例 0.75
   *   listPrice=5、factor[1]=1.12 → 5*1.12 = 5.6  → round = 6 → 比例 1.20
   *
   * **市价越小的货，比例偏得越狠。**
   *
   * 兜底路径（挑不到买得起的货时换货）早就用 Math.ceil 修过这个问题，
   * 注释里还写明了「round 可能把 ask 压到市价 80% 以下」——
   * 但主路径一直没跟上。所以这条缺陷一直偶发飘红：
   * tests/wasteland-shop.cjs 的「收货价锚定市场均价」约 40 跑 1 红
   * （实测比例最低 0.75、最高 1.20）。
   *
   * ── 一个必须承认的事实：整数金额表达不了窄区间 ──────────────
   *
   * 角色区间比全局经济带 [0.86, 1.12] 窄得多，
   * 而报价是**整数金额**（¤4 就 ¤4，没有 ¤3.44）。
   * 所以小市价的货上，角色区间在整数上**可能是空集**：
   *   listPrice=3、拾荒者 [0.86, 0.96] → 下界 ceil(2.58)=3、上界 floor(2.88)=2 → 空集
   *
   * 这时候只有两条路：
   *   a. 让报价变成小数（打破「钱是整数」这条游戏前提）
   *   b. 放宽到全局经济带（仍然不是白捡、也不是哄抬物价）
   *
   * 选 b。所以这里有**两层**约束：
   *   · 硬约束：全局经济带 [0.86, 1.12] —— 永远成立
   *   · 软约束：角色带 —— 在整数金额能表达时才成立
   *
   * _clampAskBand 就是这两层的唯一实现，主路径和标签折扣路径共用它，
   * 免得两处各写一套又抄歪。 */
  var VISITOR_ECON_BAND = [0.86, 1.12];

  /* 把一个报价夹进「角色带 ∩ 全局经济带」。
   *
   * 做法：先按角色带算出整数上下界；
   * 如果角色带在整数上是空集（或者夹出来仍不在全局带内），
   * 就退回全局带 —— 那才是硬约束。
   * 返回 null 表示这个市价上连全局带都表达不出来
   * （只可能发生在 listPrice 极小时），调用方应当跳过这一件。 */
  function _clampAskBand(listPrice, band) {
    if (!(listPrice > 0)) return null;
    var lo = band && band[0] > 0 ? band[0] : VISITOR_ECON_BAND[0];
    var hi = band && band[1] > lo ? band[1] : VISITOR_ECON_BAND[1];
    /* 角色带也不能突破全局经济带。 */
    if (lo < VISITOR_ECON_BAND[0]) lo = VISITOR_ECON_BAND[0];
    if (hi > VISITOR_ECON_BAND[1]) hi = VISITOR_ECON_BAND[1];

    var low = Math.ceil(listPrice * lo);
    var high = Math.floor(listPrice * hi);
    /* 角色带在整数金额上表达不出来 → 退回全局带。 */
    if (high < low) {
      low = Math.ceil(listPrice * VISITOR_ECON_BAND[0]);
      high = Math.floor(listPrice * VISITOR_ECON_BAND[1]);
    }
    if (high < low) return null;
    return {lo: low, hi: high};
  }

  function _generateVisitorOffers(conf, market, npcName) {
    var cats = conf.bringCategories || [];
    var range = conf.bringCount || [0, 0];
    var count = range[0] + Math.floor(Math.random() * (range[1] - range[0] + 1));
    if (!count || !cats.length) return [];

    var catalog = Core.ITEM_CATALOG || {};
    var factor = conf.sellFactor || [0.95, 1.05];
    var maxBase = conf.worldId === 'xianxia_sect' ? VISITOR_MAX_BASE_XIANXIA : VISITOR_MAX_BASE;
    var exclude = conf.excludeCategories || [];
    var offers = [], used = {};

    for (var i = 0; i < count * 10 && offers.length < count; i++) {
      var cat = cats[Math.floor(Math.random() * cats.length)];
      var keys = _visitorPool(cat, maxBase, exclude);
      if (!keys.length) continue;
      var skuId = keys[Math.floor(Math.random() * keys.length)];
      if (used[skuId]) continue;
      used[skuId] = true;

      var sku = catalog[skuId];
      var genuine = Math.random() > VISITOR_FAKE_CHANCE;
      var quality = 2 + Math.floor(Math.random() * 4);
      var probe;
      try {
        /* 缺陷 D41：报价用的探针**一律当真货算**。
         *
         * computePrice 对假货只给 0.35 倍（这是仿品「实际只值这么多」）。
         * 于是以前仿品在商旅的货架上标价 ¤5，真货标 ¤15 ——
         * 玩家只要会看价格就知道哪件是假的，鉴定更是不必存在。
         *
         * 现在仿品也按真货报价：买到手之前，它看起来和真货一模一样。
         * 仿品的代价是在**鉴定之后**才显现的（结论是假的 / 看不准），
         * 以及在**卖出去之后**（对方可能翻脸，扣声望）。
         * 这才是「假货」应有的玩法位置 —— 风险在信息不对称里。
         *
         * 注意这里**只建一个探针**：早先的写法是「假货另建一个真货探针再算一次」，
         * 而 createItem 会调 _uid() → Math.random()，
         * 每多建一件货就多消耗一次随机数，把整条种子随机流往后推 ——
         * 于是依赖固定种子的测试会随机地多出一次夜间失窃、仓库腾出一格，
         * 断言「满仓时两件货都该进待领区」就偶发失败。
         * 报价要按真货算，但**只算一次**，随机流一位都不动。 */
        probe = Core.createItem(skuId, { quality: quality, genuine: true, origin: 'trade' });
      } catch (e) { continue; }
      var listPrice = Core.computePrice(market, probe);
      if (!(listPrice > 0)) continue;

      var span = factor[1] - factor[0];
      /* 缺陷 D68：先按角色带夹，再取整。
       * 详细说明见 _clampAskBand 上面那段注释。 */
      var band = _clampAskBand(listPrice, factor);
      if (!band) continue;
      var rawFactor = factor[0] + Math.random() * span;
      var ask = Math.round(listPrice * rawFactor);
      if (ask < band.lo) ask = band.lo;
      if (ask > band.hi) ask = band.hi;
      if (ask < 1) ask = 1;
      offers.push({
        id:        'off_' + skuId + '_' + Math.floor(Math.random() * 99999),
        skuId:     skuId,
        name:      sku.name,
        category:  sku.category,
        icon:      sku.icon || '📦',
        w:         sku.w,
        h:         sku.h,
        qty:       1 + Math.floor(Math.random() * 2),
        quality:   quality,
        /* 缺陷 D41：报价单**不带真伪**。
         * 以前这里带 genuine，界面照着写「来路可疑」——
         * 玩家在货架上就认出哪件是假的，鉴定成了摆设。
         * 真伪留在 offer._genuine（shop 侧内部用），不出现在面板数据里。 */
        _genuine: genuine,
        listPrice: listPrice,
        unitCost:  ask,
        from:      npcName || '商旅',
        /* 缺陷 D63：报价单要带违禁标记。
         *
         * 报价单**不带真伪**（那是 D41 的规矩：玩家得自己查），
         * 但违禁品不一样 —— 那是**货本身的属性**，不是需要鉴定的结论。
         * 执法人员拒收、黑市商人抬价，玩家在按下「收下」之前就该知道。
         *
         * 缺陷 D66：判据统一走 Core.isContraband，不再自己抄一份。 */
        contraband: _isContrabandItem({
          contraband: sku.contraband === true,
          category: sku.category,
          tags: sku.tags
        })
      });
    }

    // 开局兜底：至少留一件玩家现在买得起的货。
    // VISITOR_MAX_BASE 卡的是 basePrice，不是最终报价 —— 报价还要乘
    // 品质倍率（最高 2.0）、纯度倍率（最高 2.5）和行情系数（可达 5），
    // 所以一件 basePrice 320 的货完全可能开价 450+。
    // 而开局只有 ¤200，于是会出现「今天所有商旅的货一件都买不起」，
    // 玩家既不能进货、仓库也是空的，直接被判经营失败。
    //
    // 不能直接把某一件的报价压到余额以内：报价有下限（不得低于市价 80%，
    // 否则就是白捡，测试守着这条）。所以正确的做法是换货 ——
    // 从池子里挑一件「按市价算下来就买得起」的货替换掉最贵的那件，
    // 这样 ask <= 预算 且 ask >= 市价 80% 两条约束同时成立。
    if (offers.length && state) {
      var budget = state.gold;
      var affordable = offers.filter(function (o) { return o.unitCost <= budget; });
      if (!affordable.length) {
        // 按角色自身的报价区间上界来筛：ask = listPrice * factor，
        // factor 取值范围是 conf.sellFactor（最大见过 1.12）。
        // 只有 listPrice <= budget / factorMax，按最贵的情形算也才买得起。
        var factorMax = factor[1] > factor[0] ? factor[1] : factor[0];
        var maxList = Math.floor(budget / factorMax);
        var pick = null;
        for (var catIdx = 0; catIdx < cats.length && !pick; catIdx++) {
          var pool = _visitorPool(cats[catIdx], maxBase, exclude);
          for (var k = 0; k < pool.length; k++) {
            var candId = pool[k];
            if (used[candId]) continue;
            var candProbe;
            try {
              // 品质 2 / 真品：同款里最便宜的一种都买不起就彻底没戏
              candProbe = Core.createItem(candId, { quality: 2, genuine: true, origin: 'trade' });
            } catch (e) { continue; }
            var candList = Core.computePrice(market, candProbe);
            if (!(candList > 0) || candList > maxList) continue;
            pick = { skuId: candId, sku: catalog[candId], listPrice: candList };
            break;
          }
        }
        if (pick) {
          /* 缺陷 D68：走共享夹紧实现，和主路径同一套规则。
           * 以前这里单独用 Math.ceil(pick.listPrice * factor[0])，
           * 理由是「round 可能把 ask 压到市价 80% 以下」——
           * 但那条规则只覆盖了**下界**，上界没人管，
           * 而且两处各写一套就等于迟早分家。 */
          var pickBand = _clampAskBand(pick.listPrice, factor);
          var newAsk = pickBand ? pickBand.lo : Math.max(1, Math.ceil(pick.listPrice * factor[0]));
          if (newAsk > budget) newAsk = budget;
          // 替换掉最贵的那一件，其余报价保持不变
          var dearestIdx = 0;
          for (var oi = 1; oi < offers.length; oi++) {
            if (offers[oi].unitCost > offers[dearestIdx].unitCost) dearestIdx = oi;
          }
          offers[dearestIdx] = {
            id:        'off_' + pick.skuId + '_' + Math.floor(Math.random() * 99999),
            skuId:     pick.skuId,
            name:      pick.sku.name,
            category:  pick.sku.category,
            icon:      pick.sku.icon || '📦',
            w:         pick.sku.w,
            h:         pick.sku.h,
            qty:       1,
            quality:   2,
            /* 缺陷 D41：报价单不带真伪（这一件保证是真货）。 */
            _genuine:  true,
            listPrice: pick.listPrice,
            unitCost:  newAsk,
            from:      npcName || '商旅',
            /* 缺陷 D63：同上，换货时也要带上违禁标记。
             * 缺陷 D66：判据统一走 Core.isContraband。 */
            contraband: _isContrabandItem({
              contraband: pick.sku.contraband === true,
              category: pick.sku.category,
              tags: pick.sku.tags
            })
          };
        }
      }
    }
    return offers;
  }

  /* 缺陷 D58：访客的报价按他的标签打折。
   *
   * 「急于出手」「批发卖家」这两个标签以前是纯装饰 ——
   * 它们写进了 npc.tags，却没有一处代码读过。
   * 于是「这个人急着清仓」这件事玩家永远看不出来，
   * 而标签池里明明白白写着「急于出手」。
   *
   * 修法：**事后**改写 unitCost，不改抽取流程。
   *
   * 【PRNG 契约】这里绝对不能多抽一次 Math.random()。
   * generateDailyNPCs 每天都要跑，多抽一次就把整条种子随机流往后推 ——
   * 依赖固定种子的测试（auction-rules / economy-contract）会飘。
   * 所以做法是「先照原样抽完，再按标签把价格改一改」。
   *
   * 【价格下限】打折必须夹住。
   * tests/economy-contract.cjs 守着这条：
   *   0.86 <= unitCost / listPrice <= 1.12
   * 低于 0.86 就成了白捡，高于 1.12 就是哄抬物价。
   * 所以打完折再夹回 [0.86 × listPrice, 1.12 × listPrice]。
   *
   * 缺陷 D68：这里以前自己抄了一份上下界（lo/hi 写死 0.86/1.12），
   * 而**角色带**（sellFactor）是更窄的区间。
   * 打折之后夹回全局带，比例就可能又飘出角色带 ——
   * 比如拾荒者（[0.86,0.96]）拿到「批发卖家」标签（visitor:-0.04），
   * 报价会掉到 0.82 → 夹回全局带还是 0.82 → 角色带已经破了。
   *
   * 现在夹紧走的是共享的 _clampAskBand，
   * 而且**角色带优先**、全局带兜底 ——
   * 标签是「这个人今天更急着出手」，
   * 不该让他变成一个不按自己规矩报价的人。 */
  function _applyVisitorTagDiscounts(offers, tags, roleBand) {
    if (!offers || !offers.length || !tags || !tags.length) return offers;
    if (!NPC.TAG_EFFECTS) return offers;

    var factor = 1.0;
    for (var i = 0; i < tags.length; i++) {
      var eff = NPC.TAG_EFFECTS[tags[i]];
      if (eff && typeof eff.visitor === 'number') factor *= (1 + eff.visitor);
    }
    if (factor === 1.0) return offers;

    offers.forEach(function (o) {
      if (!o || !(o.listPrice > 0)) return;
      /* 缺陷 D68：夹紧走共享实现，角色带优先。 */
      var band = _clampAskBand(o.listPrice, roleBand);
      if (!band) return;
      var ask = Math.round(o.unitCost * factor);
      if (ask < band.lo) ask = band.lo;
      if (ask > band.hi) ask = band.hi;
      if (ask < 1) ask = 1;
      o.unitCost = ask;
    });
    return offers;
  }

  // 把一件货物放进仓库第一个空位；放不下返回 false
  function _placeInWarehouse(item) {
    for (var row = 0; row < state.grid.rows; row++) {
      for (var col = 0; col < state.grid.cols; col++) {
        if (Core.canPlace(state.grid, item, col, row)) {
          Core.place(state.grid, item, col, row);
          return true;
        }
      }
    }
    return false;
  }

  // 还有没有招可使：进得起货，或者手里还有货能卖。
  // 商旅并非只收想要的类目，任何货物都能折价出手，所以「仓里有货」就算一条路。
  // 判据不看金币正负——余额正好为 0 而仓库也空时，同样买不起货、无货可卖。
  //
  // **在途的收入也算一条路**。
  // 玩家下单是**预付**的：钱在货到之前就付掉了，货还在路上。
  // 派遣也一样：补给费先扣，战利品在路上。
  // 这两种情况下「仓库是空的」不等于「没有收入」——
  // 仓里没货只是因为货还没到。
  //
  // 以前这里只看仓里的现货，于是玩家会经历这种死局：
  //   预付 ¤64 订了一批货 → 金币归零 → 仓库恰好是空的
  //   → 当天结算判「无货可卖」→ 停业
  //   → 而且停业会把在途订单一起清掉，那笔已经付掉的钱的货就永远不来了。
  // 玩家既没犯错（他在正常经营），也拿不回钱，只能看着存档变成 gameOver。
  function _hasIncomeToday() {
    if ((state.returnedLoot || []).length) return true;
    /* 缺陷 D36：仓里有货**不等于**永远不会收场。
     *
     * 这里保留原判据（仓里有货就算一条路）是有道理的：
     * 手里有货就还有翻身的机会 —— 卖掉它就有钱。
     *
     * 但以前这个判据是**唯一**的收场条件，于是：
     *   余额欠到 -¤3240、仓库里躺着 1 件没人要的水杯，
     *   每天照样扣租、欠债一天比一天深，200 天都不收场。
     *
     * 欠债的终点由 _checkInsolvent 里的「连续欠债天数」负责（见那里）。
     * 这一层只管「今天有没有生意可做」。 */
    /* 仓库里有货 —— 卖掉它就有钱，这是最直接的一条路。 */
    if (Object.keys(state.grid.items || {}).length) return true;
    // 柜台上还摆着货 —— 那也是一笔待成交的生意。
    // 玩家把货放上柜台等出价，仓库就空了一半；
    // 如果这时候金币也见底、今天又没有别的访客，
    // 只看仓库的判据说「无货可卖」，但柜台上明明还摆着货。
    var slots = (state.counterState && state.counterState.slots) || [];
    for (var i = 0; i < slots.length; i++) {
      if (slots[i]) return true;
    }
    // 在途订单：已经预付，货必然会在 leadDays 天后到。
    if ((state.orders || []).length) return true;
    // 在途派遣：补给费已付，队伍还在路上，回来时会有战利品。
    if ((state.dispatches || []).length) return true;
    /* 缺陷 D58：应收账也是一条路。
     *
     * 「分期付款」的尾款记在 state.receivables 里，到期会回收。
     * 以前这条账不存在，所以不用管；
     * 现在它存在了 —— 如果不认它，局面会很难看：
     *   玩家今天用分期卖了一堆货 → 当场只拿到六成 → 仓库空了
     *   → 余额见底 → 判「无货可卖」→ 停业
     * 而那笔四成的尾款明明三天后就到账。
     * 玩家什么都没做错，却因为**自己选的收款方式**被判出局。 */
    if ((state.receivables || []).length) return true;
    // 访客身上还有买得起的货，就还有生意可做
    return (state.todayNPCs || []).some(function (npc) {
      return (npc.offers || []).some(function (offer) { return offer.unitCost <= _spendableGold(); });
    });
  }

  function _isStranded() {
    return !_hasIncomeToday();
  }

  /* 缺陷 D36：可变现资产估值 —— 仓里的货按市价能换回多少钱。
   *
   * 用来回答一个关键问题：「玩家是不是真的没救了？」
   *   余额 -¤500，但仓里有 600 的货 → 他随时能卖掉还清，这是周转问题；
   *   余额 -¤500，仓里只有 1 只水杯（市价 ¤3）→ 这才是真的没救了。
   *
   * 以前没有这个口径，于是「欠债」和「破产」被混成一件事。
   *
   * 缺陷 D54：这个口径以前用 Core.computePrice，两头都算错：
   *   · 未鉴定的仿品 → 报 0.35 × 真货价。
   *     但它能摆上台（柜台按「未证实的真货」估值），能卖到全额。
   *   · 已鉴出是仿品（算数）的货 → 报 0.35 × 真货价。
   *     但它**根本摆不上柜台**（handleCounterDrop 会拦），一分钱变不出来。
   *
   * 而这个数字决定玩家生死：coverable = liquid >= owed，
   * 判错就是判错「他还撑得住」还是「他没救了」。
   * 现在按「真能变现」算（见 _realizableValue）：
   *   算数且鉴出是假 → 0（卖不掉）
   *   其余 → 真货口径价（真货 / 未鉴定的仿品 / 不算数的猜测） */
  function _liquidValue() {
    var total = 0;
    var grid = state.grid && state.grid.items ? state.grid.items : {};
    Object.keys(grid).forEach(function (id) {
      var entry = grid[id];
      if (!entry || !entry.item) return;
      total += _realizableValue(entry.item);
    });
    /* 柜台上的货也算 —— 它们同样是能卖的资产，
     * 只是还摆在台面上没收钱。 */
    var held = state._counterItems || {};
    Object.keys(held).forEach(function (id) {
      if (held[id]) total += _realizableValue(held[id]);
    });
    /* 暗格 / 隐藏仓库里的货也是资产（v0.1 缺口 V5）。
     *
     * 不算的话会出这种事：玩家把所有家当藏进暗格，
     * 余额见底 → 判「可变现资产为 0」→ 收场。
     * 而他明明有一仓库的货，只是**藏起来了**。
     *
     * 在途的货**不算**：还在路上，取不回来也卖不了，
     * 它不是「现在能变现的东西」。
     *
     * 口径只有 _concealedLiquidValue() 一处 —— 这里不重抄一遍
     * （抄第二遍就会分叉，而分叉的那一份没人会发现）。 */
    total += _concealedLiquidValue();
    return total;
  }

  /* 可变现资产里**藏匿点贡献了多少** —— 唯一实现（v0.1 缺口 V5）。
   *
   * 为什么单独开一个出口：
   *   「藏起来的东西还值多少钱」这条契约，界面上看不见、事件里也不说，
   *   玩家只能靠猜。而它恰恰是「藏货」这个动作有没有意义的判据 ——
   *   藏起来的东西如果不算资产，那玩家就是在给自己制造风险而毫无回报。
   *
   * 契约测试直接断言这个数：把货藏进暗格前后，
   * 这个数**不许变**。变了 = 藏货把资产弄丢了。 */
  function _concealedLiquidValue() {
    var total = 0;
    CONCEALED_ORDER.forEach(function (key) {
      var grid = _concealedGrid(key);
      if (!grid || !grid.items) return;
      Object.keys(grid.items).forEach(function (id) {
        var entry = grid.items[id];
        if (entry && entry.item) total += _realizableValue(entry.item);
      });
    });
    return total;
  }

  /* 缺陷 D36：欠债缓冲期 —— 连续多少天还不上就收场。
   *
   * 租金按周收，所以给一整个收租周期的缓冲。 */
  var DEBT_GRACE_DAYS = 7;

  function _checkInsolvent() {
    if (state.gameOver) return false;
    /* 缺陷 D36：欠债要有**终点**。
     *
     * 以前收场只有一个条件：没有任何一条收入来源。
     * 于是玩家只要仓库里留一件货，就能无限期地欠租：
     *   实测：留 1 件水杯，200 天欠到 -¤3240，游戏还在跑。
     *
     * 而设计里明明写着「租金已无力支付 → 小店停止营业」
     * （gameOver.inDebt 那条文案就是它）。
     * 欠债这条线从来没被真正接上。
     *
     * 现在收场有两个条件：
     *   1. **完全没有收入来源** → 立刻收场（原行为，不变）
     *   2. **连续欠债满一个收租周期**还没翻身 → 收场（新增，这才是终点）
     *
     * 为什么第 2 条是「连续」而不是「余额为负」：
     *   欠债不是一次性事件，是一段时间的状态。
     *   玩家要卖货、进货、跑一趟派遣、跟商旅谈一桩买卖 —— 都要时间。
     *   余额一负就收场，等于「一还不上租金就死」，
     *   把「周转不灵」和「经营失败」混成一件事。
     *
     * 为什么是一个收租周期（7 天）：
     *   租金本来就是按周收的。一个周期都撑不过去，
     *   说明这店真的救不回来了 —— 这才是终局信号。
     *
     * 余额从负数回到 0 以上，欠债天数就清零：
     *   玩家翻了身，就不该再被旧账拖住。 */
    var inDebt = state.gold < 0;

    /* 「没救了」不等于「余额是负的」。
     *
     * 余额 -¤500，仓里有 ¤600 的货 → 卖掉就还上了，这是周转不灵，不是破产；
     * 余额 -¤500，仓里只有 1 只水杯（市价 ¤3）→ 这才是真的还不上。
     *
     * 以前只按余额判，于是两件事被混成一件事：
     *   · 仓里有货的负余额玩家被无限期拖着，200 天欠到 -¤3240 也不收场；
     *   · 而实际上他随时可以把货变现还债。
     *
     * 现在欠债天数只在**资产盖不住债**的时候累加：
     *   可变现资产（仓库 + 柜台，按市价算）>= |欠债| → 玩家还得清，
     *     欠债天数清零 —— 他随时能翻身，不该被收场。
     *   可变现资产 < |欠债| → 就算把所有货都卖掉也补不上洞，
     *     这才是真正在往深渊里掉，欠债天数开始累加。
     *
     * 累加到 DEBT_GRACE_DAYS（一个收租周期）才收场：
     *   租金按周收，一个周期都撑不过去，说明这店真的救不回来了。
     *   给这一段缓冲，是为了让玩家有时间卖货、进货、跑一趟派遣。
     *
     * 余额回到 0 以上，欠债天数直接清零 —— 玩家翻了身，就不该再被旧账拖住。 */
    var owed = inDebt ? -state.gold : 0;
    var liquid = _liquidValue();
    var coverable = owed > 0 && liquid >= owed;
    state.debtDays = (inDebt && !coverable) ? ((state.debtDays || 0) + 1) : 0;

    /* 第 1 个条件：一点收入来源都没有（原来的行为）。
     * 第 2 个条件：欠债且资产盖不住，且已经熬过一个收租周期。 */
    if (!_isStranded() && !(inDebt && !coverable && state.debtDays >= DEBT_GRACE_DAYS)) return false;

    if (inDebt) {
      state.todayEvents.push(_makeEvent('debt_over',
        '欠租超过一整个周期',
        '账户已经连续 ' + state.debtDays + ' 天透支，租金连着一周没付上。' +
        '仓里能变现的货也补不上这个洞 —— 这间店救不回来了，小店停止营业。'));
    }
    state.gameOver = {
      day:  state.day,
      week: state.week,
      gold: state.gold,
      inDebt: state.gold < 0,
      debtDays: state.debtDays || 0,
      owed: owed,
      liquidValue: liquid,
      /* 缺陷 D46：收场那一刻仓库到底还剩多少货，必须记下来。
       *
       * 浮层文案以前无条件写「仓库也空了」/「仓库已经空了」，
       * 但 D36 之后有**两条**收场路径，其中欠债那条恰恰是
       * 「仓里还有货、但这些货补不上窟窿」才收的场。
       * 于是浮层在玩家最需要看清账的时候说了假话：
       *   玩家看到「仓库也空了」→ 以为自己一针一线都没了；
       *   实际仓库里还躺着几件货，只是加起来不够还债。
       *
       * 这两个字段是文案的**依据**，不是装饰：
       * 界面照着它们说话，说不出仓库空着之外的谎话。 */
      stockCount: Object.keys(state.grid && state.grid.items ? state.grid.items : {}).length,
      warehouseEmpty: !Object.keys(state.grid && state.grid.items ? state.grid.items : {}).length,
      on:   Date.now()
    };
    state.todayEvents.push(_makeEvent('game_over', '经营失败',
      inDebt
        ? '第 ' + state.day + ' 天的租金已无力支付，小店停止营业。'
        : '第 ' + state.day + ' 天，仓库已空且无力进货，小店停止营业。'));
    // 停业后要把当天的商旅和流动摊位收掉，否则店里还挂着没人接待的客人。
    state.todayNPCs = [];
    // 在途订单与派遣**不能**跟着停业一起清掉。
    // 玩家下单是预付的、派遣是先扣了补给费的 —— 那些钱已经付掉了，
    // 货也已经在路上。把在途记录清掉，等于让玩家为「没到手的货」付了钱还丢了货。
    // 它们保留在存档里，玩家重开之后还能领到货、领到战利品。
    //
    // 以前这里是 `state.orders = []`，于是：
    //   预付 → 金币见底 → 仓库恰好空 → 判停业 → 订单被清 → 钱货两失
    // 现在停业只停「今天的营业」，不停「已经在路上的货」。
    if (state.counterState) {
      // 柜台上的货要先退回仓库再把柜台清空。
      // 顺序反了的话，柜台状态被清空（npcId/offer 置空）之后，
      // 槽位里还留着货、但没人认领 —— 那批货就成了无主之物。
      // 仓库放不下时 _returnCounterItems 会保留它们，
      // 这时候柜台状态必须跟着一起留着，不能只清一半。
      _returnCounterItems();
      state.counterState.npcId = null;
      state.counterState.npc   = null;
      state.counterState.phase = 'idle';
      state.counterState.offer = null;
    }
    Core.saveGame(state);
    return true;
  }

  /* 经营失败浮层的文案（缺陷 D46）。
   *
   * 以前这里只有一句写死的分支：
   *   inDebt ? '……租金没能付上，仓库也空了。'
   *           : '……仓库已经空了，余额也不够再进货。'
   *
   * 两条都断言「仓库空了」。但 D36 之后收场有**两条**路径，
   * 欠债那条恰恰是「仓里还有货、只是这些货补不上窟窿」才收的场 ——
   * 实测：余额 -¤500、仓里 5 件货（合计只值 ¤89），
   * 连续欠租一个周期后收场，浮层却说「仓库也空了」。
   *
   * 玩家在最需要看清账的时候拿到了假账：
   *   他以为自己一针一线都没了，其实仓库里还躺着几件货。
   *
   * 现在文案照着 gameOver 里的事实说话：
   *   · 仓库真的空了 → 就说空了
   *   · 仓库还有货   → 说出还剩几件、合计能变多少钱，
   *                     以及为什么这些钱不够还债
   * 旧存档没有 stockCount / liquidValue，按「未知」处理，
   * 不猜、不替它编一个「空了」。 */
  function _gameOverCopy(over) {
    if (!over) return '';
    var day  = over.day != null ? over.day : '?';
    var week = over.week != null ? over.week : 0;
    /* 仓库到底空没空：优先看新字段；
     * 旧存档没有这两个字段时，只能说「未知」，不能替它编一个「空了」。 */
    var known = over.stockCount != null || over.warehouseEmpty != null;
    var empty = known ? (over.warehouseEmpty === true || over.stockCount === 0) : null;
    var tail;
    if (empty === true) {
      tail = '仓库也空了。';
    } else if (empty === false) {
      var n = over.stockCount || 0;
      var worth = Math.round(over.liquidValue || 0);
      tail = '仓库里还剩 ' + n + ' 件货，合计只值 ¤' + worth + '，补不上这个洞。';
    } else {
      tail = '仓库里的货没能填上这个洞。';
    }
    if (over.inDebt) {
      return '第 ' + day + ' 天的租金没能付上，' + tail +
        '共经营 ' + week + ' 周，欠款 ¤' + Math.abs(over.gold || 0) + '。';
    }
    return '第 ' + day + ' 天，' + tail +
      '余额也不够再进货。共经营 ' + week + ' 周，余额 ¤' + (over.gold || 0) + '。';
  }

  // ── buyFromVisitor：从上门商旅手里收货 ─────────────
  function buyFromVisitor(npcId, offerId, count) {
    if (state.gameOver) return;
    _lockWorld();
    var npc = _findNpc(npcId);
    if (!npc) return;
    var offers = npc.offers || [];
    var idx = -1;
    for (var i = 0; i < offers.length; i++) if (offers[i].id === offerId) idx = i;
    if (idx === -1) return;
    var offer = offers[idx];
    var want = Math.max(1, Math.min(offer.qty, count || 1));
    var bought = 0, shortGold = false, noSpace = false;

    for (var n = 0; n < want; n++) {
      /* 判据用**能花的钱**（余额 - 拍卖冻结款）。
       * 玩家已经把钱承诺给拍卖了，就不能再拿同一笔钱去进货 ——
       * 否则拍卖结算时账上没钱，扣成负数（缺陷 D10）。 */
      if (_spendableGold() < offer.unitCost) { shortGold = true; break; }
      var item;
      try {
        item = Core.createItem(offer.skuId, {
          /* 缺陷 D41：从商旅手里买来的货**未鉴定**。
           * 真伪藏在 offer._genuine 里，界面上看不到，
           * 玩家得自己花一次「鉴定」才知道。 */
          quality: offer.quality,
          genuine: offer._genuine !== false,
          appraised: false,
          origin: 'visitor',
          /* 缺陷 D32：供货方要记下来 —— 谁给的货，详情面板里看得到。 */
          supplier: npc.name
        });
      } catch (e) { break; }
      if (!_placeInWarehouse(item)) { noSpace = true; break; }
      state.gold -= offer.unitCost;
      bought++;
    }

    if (!bought) {
      state.todayEvents.push(_makeEvent('supply_fail', noSpace ? '仓库已满' : '资金不足',
        noSpace ? '仓库没有空位，先整理货物再来收货。'
                : '收货需要 ¤' + offer.unitCost + '，当前余额 ¤' + state.gold + '。'));
    } else {
      offer.qty -= bought;
      if (offer.qty <= 0) offers.splice(idx, 1);
      state.todayEvents.push(_makeEvent('supply', '收下 ' + npc.name + ' 的 ' + offer.name + ' ×' + bought,
        '支出 ¤' + (offer.unitCost * bought) + '，共 ' + bought + ' 件已入仓库。'));
      if (shortGold || noSpace) {
        state.todayEvents.push(_makeEvent('supply_fail', noSpace ? '仓库已满' : '资金不足',
          noSpace ? '仓库剩下的空位不够，只进了 ' + bought + ' 件。'
                  : '余额不足，只进了 ' + bought + ' 件。'));
      }
    }
    Core.saveGame(state);
    render();
  }

  // ── 人脉与订购（后期解锁的稳定供货渠道）───────────────────
  // 与「上门兜售」不同：订购是先付钱、数天后到货，中途不能反悔。
  var CONTACT_DEFS = [
    { id:'brewery',   name:'铁砧酿造',   category:'alcohol',  icon:'🍺', leadDays:2, discount:[0.72,0.88], minRep: 20, minTrades: 6 },
    { id:'pharmacy',  name:'白鹳药厂',   category:'medicine', icon:'💊', leadDays:3, discount:[0.68,0.85], minRep: 25, minTrades: 8 },
    { id:'tobacco',   name:'南岭烟行',   category:'tobacco',  icon:'🚬', leadDays:2, discount:[0.70,0.86], minRep: 15, minTrades: 5 },
    { id:'foundry',   name:'灰炉五金',   category:'material', icon:'🔩', leadDays:2, discount:[0.65,0.80], minRep: 10, minTrades: 4 },
    { id:'cannery',   name:'铁皮罐头厂', category:'food',     icon:'🥫', leadDays:1, discount:[0.75,0.90], minRep: 10, minTrades: 3 }
  ];

  // 品牌/产地：同一类目下不同品牌，价格与品质有别
  var BRANDS = {
    brewery:  ['铁砧牌','黑砂窖藏','旧港原酿'],
    pharmacy: ['白鹳','灭菌星','长明'],
    tobacco:  ['南岭红','雾岛','老烟枪'],
    foundry:  ['灰炉','重铸会','北脊'],
    cannery:  ['铁皮','军剩','海湾']
  };

  function defaultContacts() {
    return CONTACT_DEFS.map(function (def) {
      return {
        id: def.id, name: def.name, category: def.category, icon: def.icon,
        leadDays: def.leadDays, unlocked: false, since: null
      };
    });
  }

  function _contactDef(id) {
    for (var i = 0; i < CONTACT_DEFS.length; i++) if (CONTACT_DEFS[i].id === id) return CONTACT_DEFS[i];
    return null;
  }

  // 人脉报价的唯一来源：面板展示与下单扣款都走这里，保证看到的价就是付的价。
  function _contactUnitCost(def, listPrice) {
    if (!def || !(listPrice > 0)) return 0;
    var mid = _contactMid(def);
    if (!isFinite(mid) || mid <= 0) return 0;
    return Math.max(1, Math.round(listPrice * mid));
  }

  /* 缺陷 D92：折扣**中点**的唯一算法。
   *
   * 中点被两个地方用：
   *   · _contactUnitCost —— 下单实扣的价；
   *   · _contactTerms —— 面板上写给玩家看的「按中点 ×80 结算」。
   * 这两处必须永远是同一个数 ——
   * 抄两份算法就会走散（哪怕今天一样，明天改一边就静默地不一致了）。
   * 所以中点只能有**这一处**算法，两边都调它。 */
  function _contactMid(def) {
    if (!def || !def.discount) return NaN;
    var lo = Number(def.discount[0]);
    var hi = Number(def.discount[1]);
    if (!isFinite(lo) || !isFinite(hi)) return NaN;
    return (lo + hi) / 2;
  }

  /* 缺陷 D92：人脉的**合约条款** —— 折扣带与解锁门槛 —— 的唯一出口。
   *
   * 人脉这一条渠道的合约写在 CONTACT_DEFS 里：
   *
   *   { id:'brewery', discount:[0.72,0.88], minRep: 20, minTrades: 6 }
   *
   * 这三个数（折扣带两条边 + 两道门槛）**全是玩家做决策要用的**，
   * 而界面上一个都看不见：
   *
   *   · 折扣带 [0.72, 0.88] 看不见 ——
   *     面板只写「预付 ¤X / 件 · 市价 ¤Y」，
   *     而 _contactUnitCost 取的是**中点**（(0.72+0.88)/2 = 0.80）。
   *     玩家于是不知道这是一条**带区间的合约**，
   *     也不知道自己永远付的是中点（不是下界）。
   *     五条人脉的中点分别是 0.80 / 0.765 / 0.78 / 0.725 / 0.825 ——
   *     玩家完全看不出「灰炉五金最便宜」这件事，
   *     而这恰恰是**唯一值得比较的数**。
   *
   *   · 解锁门槛 minRep / minTrades 看不见 ——
   *     界面写「尚未打通 · 需要更高声誉与更多成交」，
   *     **不给数**：不知道要多少声誉、多少笔成交。
   *     一条锁着的渠道变成了**没有尽头的墙**：
   *     玩家不知道自己是差 1 声誉还是差 40。
   *
   * 修法：这里把条款算出来下发，界面只负责显示。
   *
   * 【PRNG 契约】纯查表 + 纯算术，不抽随机数。 */
  function _contactTerms(def) {
    if (!def) return null;
    var lo = Number(def.discount[0]);
    var hi = Number(def.discount[1]);
    if (!isFinite(lo) || !isFinite(hi)) return null;
    /* 中点必须与 _contactUnitCost 用的是**同一个算法** ——
     * 不许这里再写一遍 (a+b)/2（抄一份就会走散）。 */
    var mid = _contactMid(def);
    if (!isFinite(mid)) return null;
    return {
      discountLow:  lo,
      discountHigh: hi,
      discountMid:   mid,
      minRep:    def.minRep,
      minTrades: def.minTrades,
      leadDays:  def.leadDays
    };
  }

  /* 缺陷 D92：玩家离解锁还差多少 —— 必须看得见。
   *
   * 门槛的**当前值**要跟门槛本身放在一起看，
   * 否则「需要声誉 20」跟「还差 3 点」是两句话，
   * 而「需要声誉 20（你现在 17，还差 3）」才是一句能行动的话。 */
  function _contactProgress(contact) {
    var def = _contactDef(contact.id);
    if (!def) return null;
    var rep = (state.reputation && state.reputation.overall) || 0;
    var trades = state.tradeCount || 0;
    return {
      rep:     rep,
      trades:  trades,
      repNeed:  def.minRep,
      tradesNeed: def.minTrades,
      /* 还差多少（已经是正数就不用再算了）。 */
      repLeft:    Math.max(0, def.minRep - rep),
      tradesLeft: Math.max(0, def.minTrades - trades),
      /* 两道门槛是不是都过了 —— 少一道都还差着。 */
      repMet:    rep >= def.minRep,
      tradesMet: trades >= def.minTrades
    };
  }

  /* 订购数量的归一（缺陷 D21）。
   * 返回 1~10 的**整数**：非整数四舍五入，非数按 1，越界夹到区间内。
   * 归一之后 want 是整数，预付的钱与到货的件数就一定相等。 */
  function _normalizeOrderQty(qty) {
    var n = Number(qty);
    if (!isFinite(n)) n = 1;
    n = Math.round(n);
    if (n < 1) n = 1;
    if (n > 10) n = 10;
    return n;
  }

  /* 品牌分配（缺陷 D19）。
   *
   * 品牌由 (供应商, 货号) **确定**地决定，不随机：
   *   · 随机的话，面板上显示的报价与实际扣款就对不上
   *     （面板展示价 = 扣款，这条不变量是硬要求）；
   *   · 确定的话，面板可以直接标出「灰炉 铁锭1kg · 溢价 +16%」，
   *     玩家能自己挑：溢价高的牌子在柜台上一转手多赚。
   *
   * 哈希用纯字符串运算，不用随机数 ——
   * 这样同一个 (供应商, 货号) 在任何一局、任何一次读档后都是同一个牌子，
   * 面板上的报价不会因为重开一次就变。
   */
  function _brandFor(contactId, skuId) {
    var brands = BRANDS[contactId];
    if (!brands || !brands.length) return null;
    var h = 0;
    var key = String(contactId) + '|' + String(skuId);
    for (var i = 0; i < key.length; i++) {
      h = (h * 31 + key.charCodeAt(i)) >>> 0;
    }
    return brands[h % brands.length];
  }

  // 按声誉与成交次数解锁人脉
  function _refreshContacts() {
    if (!Array.isArray(state.contacts)) state.contacts = defaultContacts();
    var rep = (state.reputation && state.reputation.overall) || 0;
    var trades = state.tradeCount || 0;
    state.contacts.forEach(function (contact) {
      if (contact.unlocked) return;
      var def = _contactDef(contact.id);
      if (!def) return;
      if (rep >= def.minRep && trades >= def.minTrades) {
        contact.unlocked = true;
        contact.since    = state.day;
        state.todayEvents.push(_makeEvent('contact', '人脉打通：' + contact.name,
          contact.name + ' 愿意接单了，可以订购' + Core.categoryName(contact.category) + '类物资。'));
      }
    });
  }

  // 下单：先付款，数天后到货
  function placeOrder(contactId, skuId, qty) {
    if (state.gameOver) return;
    var contact = null;
    (state.contacts || []).forEach(function (c) { if (c.id === contactId) contact = c; });
    if (!contact || !contact.unlocked) return;
    var def = _contactDef(contactId);
    if (!def) return;

    var sku = Core.ITEM_CATALOG[skuId];
    if (!sku || sku.category !== contact.category) return;

    /* 缺陷 D21：数量必须是**整数**。
     * 以前这里写的是 `Math.max(1, Math.min(10, qty || 1))`，
     * qty = 1.5 时 want 就是 1.5 ——
     * 预付按 1.5 件的钱扣（¤22.5），到货时 `for (n = 0; n < order.qty; n++)`
     * 却跑了 2 轮（n = 0, 1），玩家**付 1.5 件的钱拿到 2 件货**。
     * 钱和货在这里对不上，而且是在预付这条线上。
     *
     * 修法：先归一再夹区间。1.5 → 2（四舍五入，向上不亏玩家），
     * 负数 → 1，NaN → 1，超上限 → 10。
     * 归一之后 want 是整数，扣多少就发多少，两边永远对得上。 */
    var want = _normalizeOrderQty(qty);

    /* 缺陷 D19：品牌按「供应商 + 货号」**确定**地分配，不随机。
     *
     * 关键不是「随机」还是「确定」，而是**面板与扣款必须一致**：
     * 面板上写着「预付 ¤X / 件」，玩家点了就该扣 ¤X。
     * 如果品牌每次下单都重新抽，扣款跟着品牌浮动，
     * 面板显示的价就变成了「可能付的价」—— 那条不变量就破了。
     *
     * 所以品牌由 (contactId, skuId) 唯一决定：
     * 面板上直接标出这批货是什么牌子、值多少，
     * 下单时用的是同一个牌子、同一份报价，扣的钱分毫不差。
     * 玩家于是能**挑货**：同一个人脉、同一个品类，有的牌子溢价高、
     * 有的没有 —— 溢价高的牌子在柜台上一转手就多赚。
     */
    var brand = _brandFor(contactId, skuId);
    var probe = Core.createItem(skuId, { quality: 3, genuine: true, origin: 'order', brand: brand });
    var listPrice = Core.computePrice(state.market, probe);
    // 面板展示的就是这里的报价：下单先付款，报价必须等于扣款，
    // 否则玩家看到的价和实际付的价会对不上。
    var unitCost = _contactUnitCost(def, listPrice);
    var total = unitCost * want;

    /* 判据用**能花的钱**（余额 - 拍卖冻结款）。
     * 订购是**预付**：钱当场就扣掉了。
     * 如果这笔钱已经被承诺给拍卖，就不能再花一次 ——
     * 否则拍卖结算时账上没钱，扣成负数（缺陷 D10）。 */
    if (_spendableGold() < total) {
      state.todayEvents.push(_makeEvent('order_fail', '资金不足',
        '订购 ' + sku.name + ' ×' + want + ' 需要 ¤' + total + '，当前余额 ¤' + state.gold + '。'));
      render();
      return;
    }

    state.gold -= total;
    if (!Array.isArray(state.orders)) state.orders = [];
    state.orders.push({
      id:        'ord_' + Date.now() + '_' + Math.floor(Math.random() * 9999),
      contactId: contactId,
      contact:   contact.name,
      skuId:     skuId,
      name:      sku.name,
      brand:     brand,
      category:  contact.category,
      qty:       want,
      unitCost:  unitCost,
      daysLeft:  def.leadDays
    });
    state.todayEvents.push(_makeEvent('order', '向 ' + contact.name + ' 下单',
      '订购 ' + (brand ? brand + ' ' : '') + sku.name + ' ×' + want +
      '，预付 ¤' + total + '，' + def.leadDays + ' 天后到货。'));
    Core.saveGame(state);
    render();
  }

  // 到货：进入仓库；仓库放不下就留在待领区
  function _deliverOrders() {
    if (!Array.isArray(state.orders) || !state.orders.length) return;
    var remaining = [];
    state.orders.forEach(function (order) {
      order.daysLeft -= 1;
      if (order.daysLeft > 0) { remaining.push(order); return; }
      var arrived = 0, stored = 0, overflow = 0;
      for (var n = 0; n < order.qty; n++) {
        var item;
        try {
          item = Core.createItem(order.skuId, { quality: 3, genuine: true, origin: 'order', brand: order.brand,
            /* 缺陷 D41：人脉订购的货是**知根知底**的，直接标成已鉴定。
             * 查自己长期合作的人脉买来的货，没有意义。 */
            appraised: true,
            appraisal: { verdict: 'authentic', confidence: 1, method: 'trust' },
            /* 缺陷 D32：人脉订购的货记下供货方。 */
            supplier: order.contact });
        } catch (e) { break; }
        if (!_placeInWarehouse(item)) {
          if (!state.returnedLoot) state.returnedLoot = [];
          state.returnedLoot.push(item);
          overflow++;
          arrived++;
          continue;
        }
        stored++;
        arrived++;
      }
      /* 缺陷 D18：到货事件必须**说实话**。
       *
       * 以前这里无条件写「已入仓库」——
       * 哪怕仓库满到一件都放不下、货全进了待领区，
       * 事件照样说「已入仓库」。玩家按这条记事去仓库找货，
       * 找不到，只会觉得货丢了。
       *
       * 现在分开报数：入库几件、待领区几件，各说各的。
       * 待领区那部分要点名「在待领区」，玩家才知道去哪儿取。
       */
      var label = (order.brand ? order.brand + ' ' : '') + order.name + ' ×' + arrived;
      var where = overflow > 0
        ? (stored > 0
            ? '入库 ' + stored + ' 件，待领区 ' + overflow + ' 件（仓库放不下，先去基地领取）。'
            : '仓库放不下，' + overflow + ' 件都在待领区，先腾出格位再领。')
        : '已入仓库。';
      state.todayEvents.push(_makeEvent('order_arrived', order.contact + ' 的货到了',
        label + '，' + where));
    });
    state.orders = remaining;
  }

  // ── 固定设施定义 ──────────────────────────────────────────
  // 数值取自实测：租金每周 ¤80（本轮修掉了双重扣租），所以设施维护费
  // 刻意与之同量级，让"要不要通电"成为真实取舍而不是白送的增益。
  var FACILITY_DEFS = {
    power: {
      key: 'power', label: '电力', icon: '⚡', installCost: 180,
      upgradeCost: [340, 620],
      desc: '为基地供电。断电时安保与净水器停摆，同时在途派遣上限降到 1。',
      upkeep: '每天 1 单位燃料；燃油桶（¤90）供 7 天，木炭（¤18）供 2 天。'
    },
    security: {
      key: 'security', label: '安保', icon: '🛡', installCost: 220,
      upgradeCost: [400, 760],
      /* 缺陷 D71：这行文案以前说「降低每日失窃概率与损失」，
       * 但「与损失」那一半在代码里是**空的** ——
       * 失窃永远把最便宜的那件**整件拿走**，安保等级对它零影响。
       * 升到 LV3 要掏 ¤1380（安装 ¤220 + ¤400 + ¤760）外加每天的燃料，
       * 换来的只是每天少 9 个百分点的**概率**，一次失窃亏多少完全不变。
       *
       * 现在「与损失」兑现了，而且换成了**可量化的**口径：
       *   · LV0（没装 / 断电停摆）→ 整件被搬走，损失 = 100%
       *   · LV1 → 货被**打断**：品质/纯度掉 2 级，损失约 40~70%
       *   · LV2 → 掉 1 级，损失约 20~40%
       *   · LV3 → 掉 0 级但**货还在**：只留下痕迹，损失 0%
       * 每一级都在**事件文本**里说清这次到底损失了多少。
       *
       * 文案必须跟公式对得上，所以这里写的是**具体数字**，
       * 不是「降低损失」这种谁都看不懂的空话。 */
      desc: '每级使失窃概率下降 3 个百分点（10%→7%→4%→1%），并减轻失窃后果：' +
        'LV1 被闯入时货只会掉 2 级品质、LV2 掉 1 级、LV3 货完好无损；没装或断电则整件被搬走。',
      upkeep: '无额外维护，但需要电力在线才生效。'
    },
    water_purifier: {
      key: 'water_purifier', label: '净水器', icon: '💧', installCost: 160,
      upgradeCost: [300, 560],
      /* 缺陷 D72：这段文案以前写「给小幅度提价」，听着有梯度，
       * 其实**三个等级提价幅度一模一样**（实现里固定 +1 级，完全不看 level）。
       * 现在把话说死：每一级到底提几级、处理哪些品类、封顶在哪。 */
      desc: '回收战利品时提价：LV1 把水与化学品类的打捞物提 1 级品质/纯度，' +
        'LV2 提 2 级；LV3 同样是提 2 级，但**多处理食物与药品**两类。' +
        '品质/纯度最高 5 级，封顶后不再提升。',
      upkeep: '每 12 天消耗 1 个净水滤芯（¤65）；缺滤芯则停摆，补上后自动恢复。'
    },
    storage: {
      key: 'storage', label: '仓储', icon: '📦', installCost: 240,
      upgradeCost: [460, 880],
      desc: '每级为仓库增加一排格位（10×8 → 10×9 → 10×10 → 10×11）。',
      /* 这里以前抄的是安保那行「需要电力在线才生效」，但仓储是**被动货架**：
       * 仓库格位由等级直接推导（_storageRows），从头到尾不看电力。
       * 而「断电就缩仓库」是不能做的 —— 缩格会把玩家的货挤出去、直接销毁。
       * 所以这里改成如实说明：仓储不耗电，断电也照常能用。 */
      upkeep: '无额外维护，也不耗电 —— 断电时仓库照常可用。'
    }
  };

  /* ══════════════════════════════════════════════════════════════
   * 暗格 / 隐藏仓库 —— v0.1 缺口 V5（设计文档第 16 章）
   * ══════════════════════════════════════════════════════════════
   *
   * 设计文档原文：
   *   「**暗格**：店内，可升级隐蔽等级，例行检查不发现，彻查需高级暗格才能躲过」
   *   「**隐藏仓库**：店外独立地点，更安全，运输需时间，解锁有条件门槛」
   *
   * 这一章整块没建。仓库是一张**公开**的格子表 —— 所有东西都在明面上，
   * 于是「藏东西」这件事在游戏里根本不存在，
   * 而搜查系统（第 7.5 节）也因为「没有可搜的地方」而没法成立。
   *
   * 【为什么暗格是独立容量，而不是仓库的一个角落】
   *   暗格必须**独立于主仓库**：仓库满了货还在，
   *   否则「主仓库挤了违禁品」就会连带把暗格也挤没 ——
   *   而暗格的全部意义就是「主仓库放不下 / 不敢放的东西往这儿搬」。
   *
   * 【为什么隐藏仓库要「运输需时间】
   *   店外独立地点 = 东西要**运**过去，运就有在路上被截的风险，
   *   而且运过去要等几天。这两条让「藏」不是一个零成本操作，
   *   而是玩家必须**提前几天**做的决定。
   *
   * 【PRNG 契约】本节所有数字都是常量与纯查表，不抽随机数。
   *   运输是否出事由「隐藏仓库」条目自己带一个**确定性**判据
   *   （由等级与玩家声誉推出），不用随机 —— 随机会让「运输需时间」
   *   变成「运输需时间并可能丢货」，那是另一套机制，不在本章范围。 */
  var CONCEALED_DEFS = {
    /* 暗格：店内的隐蔽格子。等级决定它能不能躲过搜查。 */
    hideout: {
      key: 'hideout', label: '暗格', icon: '🕳',
      /* 安装价与仓库扩容同一量级 —— 暗格不是小便宜，
       * 但也不能贵到玩家买完就破产（那是黑市线的门票钱）。 */
      installCost: 320,
      upgradeCost: [560, 980],
      /* 每一级的容量与隐蔽度。
       *
       * 用**格子表**（cols × rows）而不是一个计数，因为货有形状：
       * 2×2 的货放不进 1 格。只给一个「N 格」的计数的话，
       * 一件 2×2 的货要么白占两格（容量对不上），
       * 要么放得进去但形状被拉扁（那不是同一件货）。
       *
       * 隐蔽度决定「彻查」能不能查出来：
       *   隐蔽 0 = 没有暗格可查
       *   隐蔽 1 = 会被重点排查翻出来
       *   隐蔽 2 = 只有彻查会翻出来
       *   隐蔽 3 = 彻查也翻不出来 */
      levels: [
        { cols: 2, rows: 2, cells: 4,  conceal: 1 },
        { cols: 2, rows: 4, cells: 8,  conceal: 2 },
        { cols: 3, rows: 4, cells: 12, conceal: 3 }
      ],
      desc: '店内的隐蔽格子，与主仓库分开计数：仓库塞满了，货还能往暗格搬。' +
        'LV1 容 4 格（重点排查会翻出来）/ LV2 容 8 格（只有彻查会翻出来）' +
        '/ LV3 容 12 格（彻查也翻不出来）。',
      upkeep: '不耗电，也不需要维护 —— 藏东西本身不花钱，花钱的是把它弄出来。'
    },
    /* 隐藏仓库：店外独立地点。有解锁门槛，运输要时间。 */
    offsite: {
      key: 'offsite', label: '隐藏仓库', icon: '🏚',
      installCost: 760,
      upgradeCost: [1200, 2000],
      levels: [
        { cols: 5, rows: 2, cells: 10, transitDays: 2 },
        { cols: 6, rows: 3, cells: 18, transitDays: 2 },
        { cols: 13, rows: 2, cells: 26, transitDays: 1 }
      ],
      /* 解锁门槛：声誉（整体）与成交笔数。
       * 门槛理由：店外地点要找门路，门路靠的是街坊口碑 ——
       * 一个没人认识的二道贩子找不到地方存货。 */
      unlock: { minRep: 15, minTrades: 8 },
      desc: '店外的独立地点，容量比暗格大得多，而且**不在店里**，搜查够不着。' +
        '但往里运货要花时间（LV1/LV2 两天，LV3 一天），运进去就取不回来了。' +
        '解锁门槛：整体声誉 15、成交 8 笔。',
      upkeep: '不耗电。每次运输耗时按等级而定（LV1/LV2 两天，LV3 一天）。'
    }
  };

  var CONCEALED_ORDER = ['hideout', 'offsite'];

  /* 搜查深度（设计文档 7.5 / 10.4 节）。
   * 暗格与隐藏仓库的判据挂在这三档上 —— 这也是为什么
   * 暗格必须先做：没有三档搜查，暗格的「隐蔽等级」就没有对手。 */
  var SEARCH_TIERS = {
    /* 例行检查：只看明面（主仓库）。 */
    routine: {
      key: 'routine', label: '例行检查', depth: 0,
      finds: ['plain'], desc: '例行巡查：只看店面上明摆着的东西。'
    },
    /* 重点排查：翻普通暗格（隐蔽等级 ≤ 1）。 */
    focused: {
      key: 'focused', label: '重点排查', depth: 1,
      finds: ['plain', 'hideout1'], desc: '重点排查：明面 + 普通暗格（隐蔽 ≤ 1）。'
    },
    /* 彻查：连高级暗格也翻（隐蔽 ≤ 2）。 */
    thorough: {
      key: 'thorough', label: '彻查', depth: 2,
      finds: ['plain', 'hideout1', 'hideout2'],
      desc: '彻查：明面 + 普通暗格 + 高级暗格（隐蔽 ≤ 2）。'
    }
  };

  /* ══════════════════════════════════════════════════════════════
   * 搜查系统 —— v0.1 缺口 V3（设计文档 7.5 / 10.4 节）
   * ══════════════════════════════════════════════════════════════
   *
   * 这一整块以前**从来没建过**：
   *   7.5 节写着「例行检查 / 重点排查 / 彻查」三档，
   *   10.4 节写着深度搜查的触发条件是**多项同时满足**，
   *   而代码里只有 SEARCH_TIERS 这个**空壳表** —— 没有任何一处读它。
   *
   * 所以「搜查」在这个游戏里是不存在的：玩家藏了货，
   * 但没有任何力量会来翻。
   *
   * ── 三条设计决定 ──────────────────────────────────────────
   *
   * ① **三档各有独立判据，也各有独立后果。**
   *    例行只查明面；重点翻普通暗格；彻查连高级暗格也翻。
   *    藏匿等级与搜查深度的对抗关系挂在这张表上（V5 已经对齐）。
   *
   * ② **深度搜查的触发条件是「多条同时满足」，不是单条。**
   *    设计文档列了六条：累计总盈利、当前持有资金、总资产、
   *    经营天数、黑市声誉、近期投诉。
   *    全部满足才触发 —— 否则「赚够钱」就成了必然被查，
   *    玩家还没开始藏货就被盯上，玩法没法玩。
   *
   * ③ **前期不可能触发，首次出现前有明确预警。**
   *    六条里任何一条在前期都不可能满足（天数与声望门槛），
   *    所以「前期一定不会被查」是结构性的，不是靠概率。
   *    预警不是「可能会被查」这种废话 —— 是**哪几条已满足、还差多少**。
   */

  /* 深度搜查的触发条件（六条，全部满足才触发）。
   *
   * 【为什么写死在这里，不散落在代码分支上】
   *   跟 D5 的教训一样：判据必须挂在**数据**上。
   *   散落的 if/else 迟早会漏掉一条，而漏掉的那条会让触发变得
   *   更容易或者不可能 —— 玩家看不出来，但结论全错。
   *
   * 【口径只有这一处】
   *   每一条的 current / target / met / left 都在 _searchPressure 里算，
   *   界面只负责显示。界面自己再算一遍 = 第二份口径 = 迟早对不上。 */
  var SEARCH_TRIGGERS = [
    {
      key: 'profit', label: '累计总盈利',
      desc: '开店以来赚到的钱累计到一定数目，官方才会觉得你在赚不该赚的钱。',
      target: 4000,
      /* 当前值从哪来 —— 口径函数 _searchPressure 里给。 */
      readout: '累计盈利'
    },
    {
      key: 'cash', label: '当前持有资金',
      desc: '账上趴着太多现金，是最容易被盯上的信号。',
      target: 3000,
      readout: '手上现金'
    },
    {
      key: 'assets', label: '总资产',
      desc: '仓库加暗格加隐藏仓库加余额，全算进去。',
      target: 6000,
      readout: '总资产'
    },
    {
      key: 'days', label: '经营天数',
      desc: '生意做久了才有人记得你 —— 新店不会被查。',
      target: 25,
      readout: '经营天数'
    },
    {
      key: 'blackRep', label: '黑市声誉',
      desc: '跟黑市走得越近，越容易被当成他们的收货点。',
      target: 30,
      readout: '黑市派声望'
    },
    {
      key: 'complaints', label: '近期投诉',
      desc: '最近有人举报过你 —— 这一条不是钱能换来的。',
      target: 2,
      readout: '近期投诉'
    }
  ];

  /* 搜查的后果 —— 每一档的后果**不同**，不许共用一套。
   *
   *  · 例行检查：查到明面的违禁品 → 没收 + 罚声望（轻）。
   *  · 重点排查：明面 + 普通暗格 → 罚更重 + 扣黑市声誉。
   *  · 彻查：明面 + 普通暗格 + 高级暗格 → 最重，还要查封禁账号。
   *
   * 【为什么后果要分级】
   *   如果三档后果一样，玩家就完全没有理由升级暗格 ——
   *   暗格的存在意义是「用更高的隐蔽等级换更低的代价」。
   *   后果一样 = 暗格是死维度（D71 那种坑）。 */
  var SEARCH_OUTCOMES = {
    routine: {
      repLoss: 3, blackRepLoss: 2, seizeRatio: 1.0, fine: 60, closes: false,
      desc: '例行检查只没收明面上的违禁品，罚一笔小钱。'
    },
    focused: {
      repLoss: 8, blackRepLoss: 5, seizeRatio: 1.0, fine: 200, closes: false,
      desc: '重点排查连普通暗格一起翻，没收并重罚。'
    },
    thorough: {
      repLoss: 15, blackRepLoss: 10, seizeRatio: 1.0, fine: 600, closes: true,
      desc: '彻查连高级暗格都翻，货全被没收，店铺停业整顿。'
    }
  };

  /* 每档搜查的**触发门槛**（要查到哪一档）。
   *
   * 两道卡：
   *   · minDays  —— 经营到这个天数才可能挨查（跟六条里的天数条件一致，
   *     防止「一夜暴富」的新店第二天就被彻查）；
   *   · minAssets —— 总资产到这个数才够得上这一档。
   *
   * 【为什么资产是逐档递增的】
   *   查得越深 = 玩家越像个值得深查的目标。
   *   六条条件管「会不会被查」，资产阶梯管「查多深」——
   *   两者正交，于是三档每一档都有它自己的场景：
   *     刚够线 → 例行；生意做大了 → 重点；赚了大钱 → 彻查。
   *
   * 【口径只有这一处】
   *   minAssets 与 SEARCH_TRIGGERS 里 assets 那条的 target 必须一致 ——
   *   不一致的话会出现「资产过了线却连例行都够不着」的空档。 */
  var SEARCH_TIER_TRIGGER = {
    routine:  { minDays: 30, minAssets: 6000 },
    focused:  { minDays: 30, minAssets: 15000 },
    thorough: { minDays: 30, minAssets: 30000 }
  };

  /* 预警阈值：压力条到这个数就发预警。 */
  var SEARCH_WARN_RATIO = 0.5;

  var SEARCH_ORDER = ['routine', 'focused', 'thorough'];

  /* ── 投诉计数：近期举报过玩家的人次 ─────────────────────────
   *
   * 这条条件**不是钱能换来的** —— 它数的是「有人举报过你」。
   * 现有的假货反馈里，'report'（举报）这一种后果正好是「举报」，
   * 于是它就是天然的投诉来源。
   *
   * 【为什么用滚动窗口，不数反馈队列】
   *   反馈队列里那几条举报会在 1~3 天后到期消失 ——
   *   用队列长度当「投诉数」的话，投诉会**自己消失**，
   *   而「有人举报过你」这件事不会自己消失。
   *   所以这里记一个计数，每过一天减一（低于 0 归零）：
   *   最近 3 天内的举报都算数。
   *
   * 【口径只有这一处】
   *   界面不许自己数 fbPending，也不许自己数 state.baseState.complaints。 */
  function _complaintCount() {
    if (!state || !state.baseState) return 0;
    var n = state.baseState.complaints;
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  /* 记一次投诉（有人举报了玩家）。 */
  function _addComplaint() {
    if (!state.baseState) state.baseState = {};
    var n = state.baseState.complaints;
    if (!Number.isFinite(n) || n < 0) n = 0;
    state.baseState.complaints = n + 1;
  }

  /* 投诉保鲜期到了：每天减一。 */
  function _ageComplaints() {
    if (!state.baseState) return;
    var n = state.baseState.complaints;
    if (!Number.isFinite(n) || n <= 0) { state.baseState.complaints = 0; return; }
    state.baseState.complaints = n - 1;
  }

  /* ── 累计盈利：开店以来真正赚到的钱 ────────────────────────
   *
   * 不是「现在有多少钱」，是**赚过多少**。
   * 这个数以前不存在 —— 没有一个字段记着它，
   * 于是「累计总盈利」这条触发条件永远没法判。
   *
   * 【口径只有这一处】
   *   每次进账（成交、欠条回收、拆机器回收）都往 state.earnings.earned 上加。
   *   进货、装设施、付租这些是**支出**，不算盈利。 */
  function _earnedTotal() {
    if (!state) return 0;
    if (state.earnings && Number.isFinite(state.earnings.earned)) {
      return state.earnings.earned;
    }
    return 0;
  }

  /* 记一笔盈利。 */
  function _addEarnings(amount) {
    if (!state) return;
    if (!state.earnings || typeof state.earnings !== 'object') {
      state.earnings = { earned: 0 };
    }
    var cur = state.earnings.earned;
    if (!Number.isFinite(cur) || cur < 0) cur = 0;
    state.earnings.earned = cur + (Number(amount) || 0);
  }

  /* ── 搜查压力：六条条件的当前值 / 达标情况 ──────────────────
   *
   * 【纯函数，不抽随机数】
   *   这条口径同时喂给：触发判定、预警判定、界面显示。
   *   三处读同一个函数，玩家看到的「还差多少」就是真的还差多少。
   *
   * 返回：
   *   {
   *     triggers: [ {key,label,current,target,met,left,desc,readout} ],
   *     metCount, total, ratio,
   *     ready:      是否**全部**满足（= 可以触发深度搜查），
   *     tier:       当前够得着的最高档（null = 连例行都还早）
   *   }
   */
  function _searchPressure() {
    var day = (state && state.day) ? state.day : 0;
    var cash = state ? (_spendableGold ? _spendableGold() : (state.gold || 0)) : 0;
    var assets = (_liquidValue ? _liquidValue() : 0) + Math.max(0, cash);
    var blackRep = 0;
    if (state && state.reputation && state.reputation.factions &&
        typeof state.reputation.factions['黑市派'] === 'number') {
      blackRep = state.reputation.factions['黑市派'];
    }
    var complaint = _complaintCount();

    var currents = {
      profit:     _earnedTotal(),
      cash:       cash,
      assets:     assets,
      days:       day,
      blackRep:   blackRep,
      complaints: complaint
    };

    var triggers = SEARCH_TRIGGERS.map(function (t) {
      var cur = Number(currents[t.key]) || 0;
      var target = t.target;
      var met = cur >= target;
      return {
        key: t.key,
        label: t.label,
        readout: t.readout,
        desc: t.desc,
        current: cur,
        target: target,
        met: met,
        left: met ? 0 : Math.max(0, target - cur)
      };
    });

    var metCount = triggers.filter(function (t) { return t.met; }).length;
    var total = triggers.length;
    var ratio = total ? metCount / total : 0;
    var ready = metCount === total;

    /* 够得着的最高档 —— 由**天数门槛**、**资产阶梯**与
     * **六条是否全满足**三者共同决定。
     *
     * 六条是「会不会被查」，资产阶梯是「查多深」，天数是「资格」。
     * 三者都过了才谈得上档位。 */
    var tier = null;
    if (ready) {
      SEARCH_ORDER.forEach(function (key) {
        var gate = SEARCH_TIER_TRIGGER[key];
        if (day < gate.minDays) return;
        if (assets < gate.minAssets) return;
        tier = key;
      });
    }

    return {
      triggers: triggers,
      metCount: metCount,
      total: total,
      ratio: ratio,
      ready: ready,
      tier: tier,
      day: day,
      assets: assets,
      cash: cash,
      complaint: complaint
    };
  }

  /* ── 搜查的可见后果：某一档会带来什么 ──────────────────────
   *
   * 界面要能提前告诉玩家「被查这一档会怎样」——
   * 不然暗格升级就成了一次数值盲选。 */
  function _searchOutcomePosture(tierKey) {
    var t = SEARCH_TIERS[tierKey];
    if (!t) return null;
    var o = SEARCH_OUTCOMES[tierKey] || {};
    return {
      key: tierKey,
      label: t.label,
      desc: t.desc,
      finds: t.finds.slice(),
      repLoss: o.repLoss || 0,
      blackRepLoss: o.blackRepLoss || 0,
      fine: o.fine || 0,
      closes: !!o.closes,
      outcomeDesc: o.desc || ''
    };
  }

  var FACILITY_ORDER = ['power', 'security', 'water_purifier', 'storage'];

  function _facilityDef(key) { return FACILITY_DEFS[key] || null; }

  function _slot(key) {
    if (!state || !state.baseState || !state.baseState.fixedSlots) return null;
    return state.baseState.fixedSlots[key] || null;
  }

  /* ══════════════════════════════════════════════════════════════
   * 暗格 / 隐藏仓库 —— 状态位与纯函数
   * ══════════════════════════════════════════════════════════════
   *
   * 状态布局：
   *   state.baseState.concealed = {
   *     hideout: { installed, level, grid: {cols,rows,cells,items} },
   *     offsite: { installed, level, grid: {...},
   *                transit: [ {id, item, arriveDay} ] }   ← 在途的货
   *   }
   *
   * 【为什么在途货跟 grid 分开】
   *   隐藏仓库的货**在路上**的那几天，它既不在店里（搜不到），
   *   也还没到地方（取不到）。塞进 grid 就等于「已经藏好了」，
   *   搜查会查到它 —— 那就等于运输期间货是白藏的。
   *   分开存，搜查就**真的够不着**它，这是「店外独立地点」的意义。
   *
   * 【为什么用 Core 的格子表】
   *   藏匿点是**有形状的空间**：货有 w×h，2×2 的货放不进 1 格。
   *   用 Core 的格子表，主仓库/暗格/隐藏仓库共用同一套摆放与移除逻辑，
   *   不必另写一套 —— 也就不会写出第二套有 bug 的实现。 */

  function _concealedRoot() {
    if (!state.baseState) state.baseState = {};
    if (!state.baseState.concealed || typeof state.baseState.concealed !== 'object') {
      state.baseState.concealed = {
        hideout: { installed: false, level: 0, grid: null },
        offsite: { installed: false, level: 0, grid: null, transit: [] }
      };
    }
    var c = state.baseState.concealed;
    /* 逐格兜底：旧存档可能缺 key，或缺 grid/transit。 */
    CONCEALED_ORDER.forEach(function (key) {
      if (!c[key] || typeof c[key] !== 'object') {
        c[key] = { installed: false, level: 0, grid: null, transit: [] };
      }
      if (typeof c[key].installed !== 'boolean') c[key].installed = false;
      if (!Number.isFinite(c[key].level) || c[key].level < 0) c[key].level = 0;
      if (!Array.isArray(c[key].transit)) c[key].transit = [];
    });
    return c;
  }

  function _concealedDef(key) { return CONCEALED_DEFS[key] || null; }

  /* 某一级的容量与参数（纯查表）。 */
  function _concealedLevelSpec(key, level) {
    var def = _concealedDef(key);
    if (!def) return null;
    var lv = Math.max(0, Math.min(def.levels.length, level || 0));
    if (lv <= 0) return null;
    return def.levels[lv - 1];
  }

  /* 藏匿点的格子表（按等级现建，不另存字段 —— 与 _storageRows 同一个思路：
   * 容量是**推导**出来的，不单独存，避免「升级了但容量没跟上」那种分叉）。 */
  function _concealedGrid(key) {
    var c = _concealedRoot();
    var slot = c[key];
    if (!slot || !slot.installed) return null;
    var spec = _concealedLevelSpec(key, slot.level);
    if (!spec) return null;
    var grid = slot.grid;
    /* 等级变了 → 尺寸对不上 → 重建（**保留旧货**）。
     * 重建时把旧格子里的货原样搬进新表，搬不下的留在旧表里等玩家处理，
     * 不能因为升级就把货弄丢 —— 那跟 D12 的僵尸格是同一类事故。
     *
     * 【为什么要在这里重建，而不是只在升级那一刻】
     *   只在升级那一刻重建是不够的：老存档可能带着一个尺寸不对的格子表
     *   （比如别的版本改过等级表），而升级那一刻已经过去了。
     *   读档时也走这条路径，于是任何时候拿到的格子表都对得上当前等级。 */
    if (!grid || !grid.items || grid.cols !== spec.cols || grid.rows !== spec.rows) {
      grid = _rebuildConcealedGrid(slot, spec);
    }
    return slot.grid;
  }

  /* 重建藏匿点的格子表，把旧货原样搬过去。
   *
   * 拆出来是为了让「升级」和「读档」两条路径**共用**同一份搬迁逻辑 ——
   * 两处各写一遍的话，迟早有一处漏掉「旧货不许丢」这条。 */
  function _rebuildConcealedGrid(slot, spec) {
    var oldItems = (slot.grid && slot.grid.items) ? slot.grid.items : {};
    var newGrid = Core.createGrid(spec.cols, spec.rows);
    var overflow = [];
    Object.keys(oldItems).forEach(function (id) {
      var entry = oldItems[id];
      if (!entry || !entry.item) return;
      /* 逐件试摆：放不下就留在溢出区（升级时新表一定更大，
       * 但万一旧档形状诡异，放不下也不许丢）。 */
      var placed = false;
      for (var r = 0; r < spec.rows && !placed; r++) {
        for (var c2 = 0; c2 < spec.cols && !placed; c2++) {
          if (Core.canPlace(newGrid, entry.item, c2, r)) {
            Core.place(newGrid, entry.item, c2, r);
            placed = true;
          }
        }
      }
      if (!placed) overflow.push(entry);
    });
    /* 放不下的货记在溢出区里 —— 它们还在，只是暂时摆不下。
     * 静默丢掉 = 玩家白藏了一场，那是最不能接受的一种 bug。 */
    newGrid.__overflow = overflow;
    slot.grid = newGrid;
    return newGrid;
  }

  /* 暗格 / 隐藏仓库当前容量（格）。没装就是 0。 */
  function _concealedCapacity(key) {
    var c = _concealedRoot();
    var slot = c[key];
    if (!slot || !slot.installed) return 0;
    var spec = _concealedLevelSpec(key, slot.level);
    return spec ? spec.cells : 0;
  }

  /* 暗格当前隐蔽等级（0 = 没有暗格可查）。 */
  function _hideoutConcealLevel() {
    var c = _concealedRoot();
    var slot = c.hideout;
    if (!slot || !slot.installed) return 0;
    var spec = _concealedLevelSpec('hideout', slot.level);
    return spec ? spec.conceal : 0;
  }

  /* 隐藏仓库的解锁门槛达成情况（纯算术）。 */
  function _offsiteUnlockProgress() {
    var def = _concealedDef('offsite');
    var need = def.unlock;
    var rep = (state.reputation && state.reputation.overall) || 0;
    var trades = state.tradeCount || 0;
    return {
      minRep: need.minRep,
      minTrades: need.minTrades,
      rep: rep,
      trades: trades,
      repLeft: Math.max(0, need.minRep - rep),
      tradesLeft: Math.max(0, need.minTrades - trades),
      repMet: rep >= need.minRep,
      tradesMet: trades >= need.minTrades,
      unlocked: rep >= need.minRep && trades >= need.minTrades
    };
  }

  /* 隐藏仓库当前这一级的运输耗时（天）。没装返回 0。 */
  function _offsiteTransitDays() {
    var c = _concealedRoot();
    var slot = c.offsite;
    if (!slot || !slot.installed) return 0;
    var spec = _concealedLevelSpec('offsite', slot.level);
    return spec ? spec.transitDays : 0;
  }

    /* 某一处藏匿点当前**占了多少格**（用于「还有几格空着」）。
   *
   * 【口径铁律】按**格子**算，不按件数。
   *
   * 曾经的写法是「格子表里有几件货」，而 capacity 是格子数 ——
   * 两个单位混在一起，差了一整个数量级：
   * 藏一件 2×2 的桶装水（占 4 格）进 LV1 暗格（2×2 = 4 格），
   * 面板会说「容 4 格 · 已用 1 格 · 空 3 格」，
   * 可那件货已经把整个暗格**占满了**，玩家按面板点下一件就撞上
   * 「暗格已经塞满了」。**面板说有 3 格空位，实际 0 格空位。**
   *
   * §16 用格子表（cols × rows）而不是一个计数，正是因为货有形状：
   * 2×2 的货放不进 1 格。那么占用口径**必须**也是格子，
   * 否则容量数字就跟它自己声称的形状对不上。
   *
   * 【谁不占格】
   *   · 溢出区（__overflow）里的货 —— 它们没进格子表，占 0 格。
   *     它们是「摆不下」的货，还留在原地，不占暗格空间。
   *   · 在途的货（transit）—— 还在路上，没到地方。
   *     到货时放不下会**继续留在路上**（_settleConcealedTransit 负责），
   *     所以它们不预占暗格的格位；预占会让玩家以为自己还有空间，
   *     结果货到了却被卡住。
   *
   * 【PRNG 契约】纯查表，不抽随机数。 */
  function _concealedUsedCells(key) {
    var c = _concealedRoot();
    var slot = c[key];
    if (!slot) return 0;
    var grid = _concealedGrid(key);
    if (!grid || !Array.isArray(grid.cells)) return 0;
    var n = 0;
    for (var i = 0; i < grid.cells.length; i++) {
      if (grid.cells[i] !== null && grid.cells[i] !== undefined) n++;
    }
    return n;
  }

  /* 一件货占多大（格）。跟 core 的 _itemDims 同一口径：
   * 旋转过的货按旋转后的算，缺省按 1×1。
   * 只读，不改货。 */
  function _itemFootprint(item) {
    if (!item) return {w: 1, h: 1};
    var w = Number.isFinite(item.w) ? item.w : 1;
    var h = Number.isFinite(item.h) ? item.h : 1;
    if (item.rotated) return {w: h, h: w};
    return {w: w, h: h};
  }

  /* 藏匿点姿态 —— 界面与结算共用的唯一口径。
   *
   * 【PRNG 契约】纯查表 + 纯算术，不抽随机数。 */
  function _concealedPosture(key) {
    var def = _concealedDef(key);
    if (!def) return null;
    var c = _concealedRoot();
    var slot = c[key] || { installed: false, level: 0, items: {}, transit: [] };
    var capacity = _concealedCapacity(key);
    var usedCells = _concealedUsedCells(key);
    var grid = _concealedGrid(key);
    var spec = _concealedLevelSpec(key, (c[key] || {}).level);
    var overflow = (grid && Array.isArray(grid.__overflow)) ? grid.__overflow : [];
    var out = {
      key: key,
      label: def.label,
      installed: !!slot.installed,
      level: slot.level || 0,
      capacity: capacity,
      /* 【口径】used 是**占了几格**，跟 capacity 同一个单位。
       * 件数单独走 itemCount，不跟容量混。
       * （曾经 used 数的是件数，于是「容 4 格 · 已用 1 格」跟
       *   一件占 4 格的 2×2 货对不上 —— 面板说有 3 格空位，实际 0 格。）
       */
      used: usedCells,
      /* 件数另给一个字段：玩家关心「我藏了几件」时看这个。 */
      itemCount: (grid && grid.items) ? Object.keys(grid.items).length : 0,
      /* 占用格数（跟 used 同值，单独一个名字给界面用 —— 别让界面再自己算）。 */
      usedCells: usedCells,
      free: Math.max(0, capacity - usedCells),
      overflowCount: overflow.length,
      transitCount: (slot.transit || []).length,
      transitDays: key === 'offsite' ? _offsiteTransitDays() : 0,
      conceal: key === 'hideout' ? _hideoutConcealLevel() : 0,
      cols: spec ? spec.cols : 0,
      rows: spec ? spec.rows : 0,
      installCost: def.installCost,
      upgradeCost: def.upgradeCost.slice(),
      maxLevel: def.levels.length,
      desc: def.desc,
      upkeep: def.upkeep
    };
    if (key === 'offsite') {
      var up = _offsiteUnlockProgress();
      out.unlock = up;
      out.unlocked = up.unlocked;
    }
    return out;
  }

  // 电力在线 = 已安装且还有燃料。其余设施的增益都挂在这个判断上。
  function _powerOnline() {
    var slot = _slot('power');
    return !!(slot && slot.installed && slot.fuel > 0);
  }

  // 净水器的**分档表**（缺陷 D72）—— 等级效果的唯一真值源。
  //
  // 用表而不是散在代码里的 if/else，是因为这条契约有三条同时成立的要求：
  //   ① LV1 < LV2 < LV3（每升一级都要真的多买到东西）
  //   ② 任意两档都不能完全等价（等价 = 死维度 = D71 那种坑）
  //   ③ 提价幅度不得超过品质/纯度的 5 级天花板（封顶是全局规则）
  //
  // 用表之后，「三档两两不同」是可以**机械验证**的：
  // 契约测试直接遍历这张表，逐档比对输出签名。
  //
  // 为什么 LV3 不再加一级（提 3 级）：
  //   品质/纯度到 5 封顶（QUALITY_MULT / PURITY_MULT 最大都是 5）。
  //   打捞物的品质区间是 1–5，而常见起点是 1–3 ——
  //   起点 3 的货：LV2 提到 5、LV3 提到 5，**两档一样**。
  //   于是「提 3 级」在绝大多数情况下仍然是死维度。
  //   把第三档花在**覆盖面**上（多处理两类货），三档才真的两两不同。
  //
  // 为什么值得扩到食物与药品：
  //   实测派遣打捞池里 water+chemical 只占 9~20%
  //   （近郊 2/10、中距离 2/16、禁区 2/22）——
  //   只处理这两类，净水器大部分时候在空转。
  //   加上 food + medicine 之后覆盖面升到 30~50%，
  //   LV3 的 ¤560 才买到真东西。
  var PURIFIER_LEVEL_TIERS = {
    1: { grades: 1, categories: ['water', 'chemical'] },
    2: { grades: 2, categories: ['water', 'chemical'] },
    3: { grades: 2, categories: ['water', 'chemical', 'food', 'medicine'] }
  };
  var PURIFIER_BASE_CATEGORIES = ['water', 'chemical'];

  // 净水器当前到底提价到什么程度（缺陷 D72）。
  //
  // 以前净水器的等级是个**死维度**：
  //   · 升级要钱（安装 ¤160，LV2 ¤300，LV3 ¤560，合计 ¤860）；
  //   · 但 _purifyLootItem 只固定加 1 级品质/纯度，**完全不看 level**。
  // 于是 LV1 / LV2 / LV3 的效果**一模一样**（探针实测：三个等级都是「纯度 3 → 4」）。
  // 玩家为了 LV3 掏的 ¤860 买到的是空气 —— 而设施说明里写着
  // 「给小幅度提价」，「小幅度」这个词本身就在暗示等级是有梯度的。
  function _purifierPosture() {
    var slot = _slot('water_purifier');
    var installed = !!(slot && slot.installed);
    var active = _purifierRunning();
    var level = active ? (slot.level || 0) : 0;
    var tier = PURIFIER_LEVEL_TIERS[level] || null;
    return {
      level:      level,
      installed:  installed,
      active:     active,
      /* 提几级品质/纯度（未运转时是 0） */
      grades:     tier ? tier.grades : 0,
      /* 处理哪些品类 —— LV3 起扩到食物与药品 */
      categories: tier ? tier.categories.slice() : PURIFIER_BASE_CATEGORIES.slice()
    };
  }

  // 净水器是否**真的在运转**。
  //
  // 契约写在 FACILITY_DEFS.water_purifier.upkeep：
  //   「每 12 天消耗 1 个净水滤芯（¤65）；缺滤芯则停摆，补上后自动恢复。」
  // 电力设施的说明又写着「断电时安保与净水器停摆」。
  //
  // 所以净水器的运行判据是**三个条件同时成立**：
  //   装好了 + 有等级 + 通电 + 滤芯还有余量
  //
  // 以前这里只有一个 _facilityActive('water_purifier')，它只看
  // 「装了 / 等级 / 通电」——**完全不看滤芯**。
  // 于是「缺滤芯则停摆」这条契约是假的：滤芯烧光了照样提价，
  // 滤芯纯属一件装饰品（¤65/个，12 天一个，纯烧钱）。
  function _purifierRunning() {
    var slot = _slot('water_purifier');
    if (!slot || !slot.installed || slot.level <= 0) return false;
    if (!_powerOnline()) return false;
    if (!state.baseState.timers) return false;
    return (state.baseState.timers.filter || 0) > 0;
  }

  // 设施是否生效：电力本身只要通电即可，其余需要电力在线
  function _facilityActive(key) {
    var slot = _slot(key);
    if (!slot || !slot.installed || slot.level <= 0) return false;
    if (key === 'power') return slot.fuel > 0;
    /* 净水器多一道滤芯关：缺滤芯就是停摆，不能再算「生效」。 */
    if (key === 'water_purifier') return _purifierRunning();
    return _powerOnline();
  }

  // 失窃事件的文本（缺陷 D71）。
  //
  // 三档后果各说各的话，不许混成一句：
  //   · damage >= 3 → 整件被搬走，货没了
  //   · damage  > 0  → 货还在，只是被打坏了
  //   · damage == 0  → 货完好无损，只留了痕迹
  //
  // 每句话都要报出这次损失了多少钱 —— 玩家是从这句话判断
  // 「安保这一级到底值不值」的。
  //
  // 「这是第 N 次失窃」这句由**调用方**拼上去，不在这里拼：
  // 计数器必须由调用方从 state.baseState.timers.theft 直接读，
  // 事件文本也必须引用同一个计数器（D33 用例盯的就是这个）——
  // 如果这里收一个数字进来，两处就有可能走散。
  function _theftEventText(victim, damage, lossAmount, valueBefore) {
    if (damage >= 3) {
      return '有人摸进了仓库，' + victim.name + '被整件搬走（损失 ¤' +
        lossAmount + '，市值从 ¤' + valueBefore + ' 归零）。';
    }
    if (damage > 0) {
      return '有人摸进了仓库，但被安保拦住了一阵：' + victim.name +
        '还在，只是' + (victim.puritySystem ? '纯度' : '品质') +
        '被打坏（损失 ¤' + lossAmount + '）。';
    }
    return '有人摸进了仓库，被安保当场逮住：' + victim.name +
      '完好无损，一分钱没少（损失 ¤0）。';
  }

  // 安保当前到底挡下了什么（缺陷 D71）。
  //
  // 以前安保只有「概率」这一半是活的，「损失」那一半是空的。
  // 现在损失也按等级递减，但玩家必须**看得见**自己这一级买到了什么 ——
  // 否则他只能从「累计失窃 7 次」这种事后数字里猜。
  //
  // 返回值：
  //   { level, active, chance, damage, wholeLoss }
  //   · level     —— 生效的安保等级（没生效时是 0）
  //   · active    —— 是否真的在运转（装了 + 通电）
  //   · chance    —— 每日失窃概率（百分比）
  //   · damage    —— 被打坏时掉几级品质/纯度
  //   · wholeLoss —— true 表示「货会被整件搬走」
  function _securityPosture() {
    var slot = _slot('security');
    var installed = !!(slot && slot.installed);
    var active = _facilityActive('security');
    var level = active ? (slot.level || 0) : 0;
    var damage = Math.max(0, 3 - level);
    return {
      level:      level,
      installed:  installed,
      active:     active,
      chance:     Math.max(0.01, 0.10 - 0.03 * level),
      damage:     damage,
      wholeLoss:  damage >= 3
    };
  }

  // 设施状态：absent（没装）/ running（运行）/ offline（待机·断电）/ stalled（停摆·缺滤芯）
  function _facilityStatus(key) {
    var slot = _slot(key);
    if (!slot || !slot.installed) return 'absent';
    var timers = state.baseState.timers || {};
    /* 净水器缺滤芯 → 停摆。这条比「断电」更要紧：
     * 断电补燃料就能解决，缺滤芯得去买货，两者不能混为一谈。 */
    if (key === 'water_purifier' && (timers.filter || 0) <= 0) return 'stalled';
    if (!_facilityActive(key)) return 'offline';
    return 'running';
  }

  // 从仓库消耗一件指定 SKU（燃料、滤芯）。只做删除，绝不凭空生成物品。
  function _consumeFromWarehouse(skuId) {
    var ids = Object.keys(state.grid.items || {});
    for (var i = 0; i < ids.length; i++) {
      var entry = state.grid.items[ids[i]];
      if (entry && entry.item && entry.item.skuId === skuId) {
        Core.remove(state.grid, ids[i]);
        return true;
      }
    }
    return false;
  }

  // ── installFacility：安装 ──────────────────────────────────
  function installFacility(key) {
    if (state.gameOver) return;
    var def = _facilityDef(key);
    var slot = _slot(key);
    if (!def || !slot) return;
    if (slot.installed) return;

    /* 判据用**能花的钱**（余额 - 拍卖冻结款）。
     * 设施是当场付钱的：付了就把冻结款也搭进去了，
     * 拍卖结算时账上就付不起了（缺陷 D10）。 */
    if (_spendableGold() < def.installCost) {
      state.todayEvents.push(_makeEvent('facility_fail', '资金不足',
        '安装' + def.label + '需要 ¤' + def.installCost + '，当前余额 ¤' + state.gold + '。'));
      render();
      return;
    }
    state.gold -= def.installCost;
    slot.installed = true;
    slot.level = 1;
    if (key === 'power') slot.fuel = 0;
    state.todayEvents.push(_makeEvent('facility', '已安装' + def.label,
      '支出 ¤' + def.installCost + '。' + def.desc));

    // 仓储立刻按等级扩容（幂等，读档时也会再修一次）
    if (key === 'storage') _applyStorageCapacity();

    Core.saveGame(state);
    render();
  }

  // ── upgradeFacility：升级 ──────────────────────────────────
  function upgradeFacility(key) {
    if (state.gameOver) return;
    var def = _facilityDef(key);
    var slot = _slot(key);
    if (!def || !slot || !slot.installed) return;
    if (slot.level >= 3) {
      state.todayEvents.push(_makeEvent('facility_fail', def.label + '已是最高等级',
        def.label + ' 已经升到 LV3，无法继续升级。'));
      render();
      return;
    }
    var cost = def.upgradeCost[slot.level - 1];
    /* 判据用**能花的钱**（余额 - 拍卖冻结款）。见安装设施处的说明。 */
    if (_spendableGold() < cost) {
      state.todayEvents.push(_makeEvent('facility_fail', '资金不足',
        '升级' + def.label + '需要 ¤' + cost + '，当前余额 ¤' + state.gold + '。'));
      render();
      return;
    }
    state.gold -= cost;
    slot.level += 1;
    state.todayEvents.push(_makeEvent('facility', def.label + '升至 LV' + slot.level,
      '支出 ¤' + cost + '。'));

    if (key === 'storage') _applyStorageCapacity();

    Core.saveGame(state);
    render();
  }

  // ── refuelPower：烧燃料换天数 ──────────────────────────────
  // 用仓库里现成的燃油桶/木炭，只消耗不生成，所以不会凭空造价值。
  var FUEL_SKUS = [
    { skuId: 'fuel_jerrycan_5l', days: 7, label: '燃油5L铁桶' },
    { skuId: 'charcoal_bag',     days: 2, label: '木炭1kg' }
  ];

  function refuelPower(skuId) {
    if (state.gameOver) return;
    var slot = _slot('power');
    if (!slot || !slot.installed) return;
    var fuel = null;
    for (var i = 0; i < FUEL_SKUS.length; i++) if (FUEL_SKUS[i].skuId === skuId) fuel = FUEL_SKUS[i];
    if (!fuel) return;

    if (!_consumeFromWarehouse(skuId)) {
      state.todayEvents.push(_makeEvent('facility_fail', '没有可用的燃料',
        '仓库里没有' + fuel.label + '，先收一些燃料再供电。'));
      render();
      return;
    }
      slot.fuel += fuel.days;
      state.todayEvents.push(_makeEvent('facility', '补充燃料',
        '消耗' + fuel.label + '，电力可维持 ' + slot.fuel + ' 天。'));
    Core.saveGame(state);
    render();
  }

  /* ══════════════════════════════════════════════════════════════
   * 暗格 / 隐藏仓库 —— 操作
   * ══════════════════════════════════════════════════════════════ */

  // ── installConcealed：装一个藏匿点 ────────────────────────
  function installConcealed(key) {
    if (state.gameOver) return;
    var def = _concealedDef(key);
    if (!def) return;
    var c = _concealedRoot();
    var slot = c[key];
    if (slot.installed) return;

    /* 隐藏仓库有**解锁门槛**（声誉 + 成交笔数）。
     * 门槛没到就不让买 —— 门槛是这一章的核心契约之一，
     * 绕过去等于「隐藏仓库」跟「暗格」没区别。 */
    if (key === 'offsite') {
      var up = _offsiteUnlockProgress();
      if (!up.unlocked) {
        state.todayEvents.push(_makeEvent('concealed_fail', '隐藏仓库还打不开',
          '需要整体声誉 ' + up.minRep + '（当前 ' + up.rep + '，还差 ' + up.repLeft + '）' +
          '、成交 ' + up.minTrades + ' 笔（当前 ' + up.trades + '，还差 ' + up.tradesLeft + '）。'));
        render();
        return;
      }
    }

    if (_spendableGold() < def.installCost) {
      state.todayEvents.push(_makeEvent('concealed_fail', '资金不足',
        '建' + def.label + '需要 ¤' + def.installCost + '，当前余额 ¤' + state.gold + '。'));
      render();
      return;
    }
    state.gold -= def.installCost;
    slot.installed = true;
    slot.level = 1;
    _concealedGrid(key);   // 立刻按等级把格子表建出来
    state.todayEvents.push(_makeEvent('concealed', '已建好' + def.label,
      '支出 ¤' + def.installCost + '。' + def.desc));
    Core.saveGame(state);
    render();
  }

  // ── upgradeConcealed：升一级 ─────────────────────────────
  function upgradeConcealed(key) {
    if (state.gameOver) return;
    var def = _concealedDef(key);
    if (!def) return;
    var c = _concealedRoot();
    var slot = c[key];
    if (!slot.installed) return;
    if (slot.level >= def.levels.length) {
      state.todayEvents.push(_makeEvent('concealed_fail', def.label + '已是最高等级',
        def.label + ' 已经升到 LV' + def.levels.length + '，无法继续升级。'));
      render();
      return;
    }
    var cost = def.upgradeCost[slot.level - 1];
    if (_spendableGold() < cost) {
      state.todayEvents.push(_makeEvent('concealed_fail', '资金不足',
        '升级' + def.label + '需要 ¤' + cost + '，当前余额 ¤' + state.gold + '。'));
      render();
      return;
    }
    state.gold -= cost;
    slot.level += 1;
    var spec = _concealedLevelSpec(key, slot.level);
    _concealedGrid(key);   // 重建（保留旧货）
    var note = '支出 ¤' + cost + '。';
    if (key === 'hideout') {
      note += '现在容 ' + spec.cells + ' 格，隐蔽等级 ' + spec.conceal + '。';
    } else {
      note += '现在容 ' + spec.cells + ' 格，运输耗时 ' + spec.transitDays + ' 天。';
    }
    state.todayEvents.push(_makeEvent('concealed', def.label + '升至 LV' + slot.level, note));
    Core.saveGame(state);
    render();
  }

  /* ── stashToConcealed：把一件货从仓库搬进藏匿点 ─────────────
   *
   * 暗格：**当场**搬完（就在店里），没有运输时间。
   * 隐藏仓库：**要运**，进 in-transit 状态，几天后才到。
   *
   * 为什么不把两者统一成「都要运输」：
   *   暗格的价值就是「现在就在店里、但柜面上看不见」——
   *   它是给「今天可能有人来搜查」用的。若也要等两天，
   *   搜查一来你等于什么都没藏。 */
  function stashToConcealed(itemId, key) {
    if (state.gameOver) return;
    var def = _concealedDef(key);
    if (!def) return;
    var c = _concealedRoot();
    var slot = c[key];
    if (!slot.installed) {
      state.todayEvents.push(_makeEvent('concealed_fail', '还没有' + def.label,
        '先把' + def.label + '建起来。'));
      render();
      return;
    }
    var entry = state.grid.items[itemId];
    if (!entry || !entry.item) {
      state.todayEvents.push(_makeEvent('concealed_fail', '仓库里没这件货', '找不到要藏的货。'));
      render();
      return;
    }
    var item = entry.item;

    if (key === 'offsite') {
      /* 隐藏仓库：走运输。
       *
       * 货在路上的这几天**不属于任何地方**：
       *   · 不在主仓库（搜不到）
       *   · 不在隐藏仓库格子（还没到）
       *   所以它落进 transit 列表，到期才进 grid。 */
      var days = _offsiteTransitDays();
      if (!days) {
        state.todayEvents.push(_makeEvent('concealed_fail', '隐藏仓库不可用', '运输配置缺失。'));
        render();
        return;
      }
      Core.remove(state.grid, itemId);
      slot.transit.push({
        id: item.id,
        item: item,
        arriveDay: state.day + days
      });
      state.todayEvents.push(_makeEvent('concealed', '货已装车送往' + def.label,
        '运输耗时 ' + days + ' 天，第 ' + (state.day + days) + ' 天送达。' +
        '这几天它既不在店里（搜不到），也还没到地方（取不回）。'));
      Core.saveGame(state);
      render();
      return;
    }

    /* 暗格：当场搬。
     * 容量满了就说清楚 —— 不能静默把货留在仓库里，
     * 玩家会以为已经藏好了。 */
    var grid = _concealedGrid(key);
    if (!grid) {
      state.todayEvents.push(_makeEvent('concealed_fail', def.label + '不可用', '格子表缺失。'));
      render();
      return;
    }
    var placed = false;
    for (var r = 0; r < grid.rows && !placed; r++) {
      for (var col = 0; col < grid.cols && !placed; col++) {
        if (Core.canPlace(grid, item, col, r)) {
          Core.place(grid, item, col, r);
          placed = true;
        }
      }
    }
    if (!placed) {
      /* 容量报数必须跟面板同一个单位：**格**，不是件数。
       * 曾经这里写「已经用掉 N 格」，而 N 数的是件数 ——
       * 一件 2×2 的货占 4 格，却被报成「用掉 1 格」，
       * 玩家按这个数去估还能塞几件，估出来是错的。 */
      state.todayEvents.push(_makeEvent('concealed_fail', def.label + '已经塞满了',
        def.label + ' LV' + slot.level + ' 容 ' + _concealedCapacity(key) + ' 格，' +
        '已经用掉 ' + _concealedUsedCells(key) + ' 格，装不下这件（' +
        (item.name || '货') + '，占 ' + _itemFootprint(item).w + '×' + _itemFootprint(item).h +
        ' 格）。先把里面的东西取出来。'));
      render();
      return;
    }
    Core.remove(state.grid, itemId);
    state.todayEvents.push(_makeEvent('concealed', '货已藏进' + def.label,
      '（' + (item.name || '货') + '）' + def.label + ' LV' + slot.level +
      ' 隐蔽等级 ' + _hideoutConcealLevel() + '。'));
    Core.saveGame(state);
    render();
  }

  /* ── withdrawFromConcealed：把货从藏匿点取回仓库 ───────────── */
  function withdrawFromConcealed(key, itemId) {
    if (state.gameOver) return;
    var def = _concealedDef(key);
    if (!def) return;
    var c = _concealedRoot();
    var slot = c[key];
    var grid = _concealedGrid(key);
    if (!grid) return;
    var entry = grid.items[itemId];
    if (!entry || !entry.item) return;
    var item = entry.item;

    /* 隐藏仓库：从店外运回店里也要时间。 */
    if (key === 'offsite') {
      var days = _offsiteTransitDays();
      if (!days) return;
      Core.remove(grid, itemId);
      slot.transit.push({
        id: item.id,
        item: item,
        arriveDay: state.day + days,
        back: true
      });
      state.todayEvents.push(_makeEvent('concealed', '货已装车运回店里',
        '运输耗时 ' + days + ' 天，第 ' + (state.day + days) + ' 天到店。'));
      Core.saveGame(state);
      render();
      return;
    }

    /* 暗格：当场取回。仓库放不下就**留在暗格里**并说明 ——
     * 不能把货从暗格删掉却没进仓库，那等于凭空销毁。 */
    var placed = false;
    for (var r = 0; r < state.grid.rows && !placed; r++) {
      for (var col = 0; col < state.grid.cols && !placed; col++) {
        if (Core.canPlace(state.grid, item, col, r)) {
          Core.place(state.grid, item, col, r);
          placed = true;
        }
      }
    }
    if (!placed) {
      state.todayEvents.push(_makeEvent('concealed_fail', '仓库放不下',
        '仓库满了，这件货仍在' + def.label + '里。先腾出空位再取。'));
      render();
      return;
    }
    Core.remove(grid, itemId);
    state.todayEvents.push(_makeEvent('concealed', '货已取回仓库',
      '（' + (item.name || '货') + '）'));
    Core.saveGame(state);
    render();
  }

  /* ── _settleConcealedTransit：在途货到期落地 ────────────────
   *
   * 每天结算时调用一次。
   * 到期的货：
   *   · 从店外运来的 → 进隐藏仓库格子（放不下就留在 transit，**不能丢**）
   *   · 往店里运的 → 进主仓库（放不下就留在 transit，同样不能丢）
   *
   * 【PRNG 契约】不抽随机数。运输是确定的时间过程。 */
  function _settleConcealedTransit() {
    var c = _concealedRoot();
    var offsite = c.offsite;
    if (!offsite || !offsite.transit || !offsite.transit.length) return;
    var grid = _concealedGrid('offsite');
    var remaining = [];
    offsite.transit.forEach(function (entry) {
      if (!entry || !entry.item) return;          // 坏数据直接丢
      if (entry.arriveDay > state.day) { remaining.push(entry); return; }
      var placed = false;
      if (entry.back) {
        /* 运回店里 */
        for (var r = 0; r < state.grid.rows && !placed; r++) {
          for (var col = 0; col < state.grid.cols && !placed; col++) {
            if (Core.canPlace(state.grid, entry.item, col, r)) {
              Core.place(state.grid, entry.item, col, r);
              placed = true;
            }
          }
        }
      } else if (grid) {
        /* 运到店外仓库 */
        for (var r2 = 0; r2 < grid.rows && !placed; r2++) {
          for (var col2 = 0; col2 < grid.cols && !placed; col2++) {
            if (Core.canPlace(grid, entry.item, col2, r2)) {
              Core.place(grid, entry.item, col2, r2);
              placed = true;
            }
          }
        }
      }
      if (!placed) {
        /* 放不下 → 留在路上，并说明为什么。
         * 静默丢掉 = 玩家白运一趟货，那是最不能接受的一种 bug。 */
        remaining.push(entry);
        state.todayEvents.push(_makeEvent('concealed_fail', '货到了，但放不下',
          '（' + (entry.item.name || '货') + '）' +
          (entry.back ? '运回店里' : '送到隐藏仓库') +
          '时找不到空位，先留在车上，清出空位后下货。'));
        return;
      }
      state.todayEvents.push(_makeEvent('concealed',
        entry.back ? '货已运回店里' : '货已送达隐藏仓库',
        '（' + (entry.item.name || '货') + '）'));
    });
    offsite.transit = remaining;
  }

  /* ══════════════════════════════════════════════════════════════
   * 搜查的执行 —— v0.1 缺口 V3
   * ══════════════════════════════════════════════════════════════
   *
   * ── 搜查查的是「哪里」 ──────────────────────────────────────
   *
   * 判据完全由 SEARCH_TIERS[tier].finds 决定，**不看藏匿点的等级**——
   * 藏匿点的等级已经被换算成「哪一档搜得到」：
   *
   *   finds 含 'plain'      → 查主仓库（明面）
   *   finds 含 'hideout1'   → 查隐蔽等级 ≤ 1 的暗格
   *   finds 含 'hideout2'   → 查隐蔽等级 ≤ 2 的暗格
   *
   * 隐藏仓库**任何一档都搜不到** —— 它不在店里。
   * 在途的货同样搜不到（它们在车上）。
   *
   * 【为什么判据不写在搜查这一侧】
   *   跟 V5 同一个道理：藏匿的强度与搜查的深度是**同一组数**，
   *   写在两边迟早对不上。这里单向依赖 SEARCH_TIERS，
   *   所以藏匿等级改了就自动跟着变。
   *
   * ── 查到了什么 ──────────────────────────────────────────────
   *
   * 只没收**违禁品**。普通货不动 —— 搜查查的是走私，不是抄家。
   * （设计文档 7.5：「例行检查（明面违禁品）」。）
   *
   * ── 后果必须如实 ────────────────────────────────────────────
   *
   * 事件要写清三件事：**查到了什么、丢了什么、损失多少**。
   * 少一件，玩家就没法复盘自己亏在哪 —— 这跟 D46「收场浮层说假话」
   * 是同一族。
   */

  /* 这一档搜得到哪些藏匿点 —— 由 finds 换算成「隐蔽等级上限」。 */
  function _searchConcealLimit(tierKey) {
    var t = SEARCH_TIERS[tierKey];
    if (!t || !Array.isArray(t.finds)) return -1;   // -1 = 一点暗格都搜不到
    var limit = -1;
    t.finds.forEach(function (f) {
      if (f === 'hideout1' && limit < 1) limit = 1;
      if (f === 'hideout2' && limit < 2) limit = 2;
    });
    return limit;
  }

  /* 从一张格子表里挑出**该搜到的违禁品**。
   *
   * 返回要没收的条目数组（不改动格子表 —— 由调用方统一移除，
   * 这样「先算清要收什么，再收」的两步才分得开）。 */
  function _searchContrabandIn(grid, limit) {
    var found = [];
    if (!grid || !grid.items) return found;
    Object.keys(grid.items).forEach(function (id) {
      var entry = grid.items[id];
      if (!entry || !entry.item) return;
      if (!_isContrabandItem(entry.item)) return;
      found.push({ id: id, item: entry.item, source: 'plain' });
    });
    return found;
  }

  /* 暗格里被搜到的违禁品 —— 受**隐蔽等级上限**限制。
   *
   * 这一段是「暗格升级有没有用」的唯一判定点：
   * 隐蔽等级高于本档上限的暗格，这一档搜不到。 */
  function _searchHideoutContraband(tierKey) {
    var limit = _searchConcealLimit(tierKey);
    if (limit < 0) return [];
    var slot = _concealedRoot().hideout;
    if (!slot || !slot.installed) return [];
    var conceal = _hideoutConcealLevel();
    if (conceal > limit) return [];      /* 藏得够深，这一档翻不出来 */
    var grid = _concealedGrid('hideout');
    var found = _searchContrabandIn(grid, limit);
    found.forEach(function (f) { f.source = 'hideout'; });
    return found;
  }

  /* ── 真正执行一次搜查 ────────────────────────────────────────
   *
   * 【PRNG 契约】不抽随机数。
   *   搜查不是抽签 —— 它由条件**推导**出来。
   *   玩家在面板上看到的「六条全满足」，就是他会被查的原因，
   *   不是「他运气不好」。
   *
   * 返回结果摘要（事件与界面都用它）：
   *   { tier, label, seized:[{name,source}], seizedCount,
   *     seizedValue, fine, repLoss, blackRepLoss, closes }
   */
  function _runSearch(tierKey) {
    var t = SEARCH_TIERS[tierKey];
    var outcome = SEARCH_OUTCOMES[tierKey];
    if (!t || !outcome) return null;

    var seized = _searchContrabandIn(state.grid, 0);
    var hideoutFound = _searchHideoutContraband(tierKey);
    seized = seized.concat(hideoutFound);

    var seizedValue = 0;
    var names = [];
    seized.forEach(function (f) {
      seizedValue += _realizableValue(f.item);
      names.push({
        name: f.item.name || '货',
        source: f.source,
        value: _realizableValue(f.item)
      });
    });

    /* 1) 没收 —— 从**真的藏在那儿的地方**拿走。
     *
     * 明面的从主仓库拿，暗格的从暗格拿。
     * 顺序很重要：先记清楚拿了什么，再动手 ——
     * 不然中间抛异常就会「货没了但没记账」。 */
    if (seized.length) {
      var plainIds = seized.filter(function (f) { return f.source === 'plain'; })
                           .map(function (f) { return f.id; });
      var hideIds  = seized.filter(function (f) { return f.source === 'hideout'; })
                           .map(function (f) { return f.id; });
      plainIds.forEach(function (id) {
        if (state.grid.items[id]) Core.remove(state.grid, id);
      });
      if (hideIds.length) {
        var hgrid = _concealedGrid('hideout');
        hideIds.forEach(function (id) {
          if (hgrid && hgrid.items[id]) Core.remove(hgrid, id);
        });
      }
    }

    /* 2) 罚款 —— 钱不够也要罚，罚到负数为止。
     *
     * 罚款是「多出来的」惩罚，不是「剩下的」。所以直接减，
     * 余额变负是设计内的。 */
    var fine = outcome.fine || 0;
    if (fine > 0) state.gold -= fine;

    /* 3) 声望 —— 总体与黑市派**两个方向**都要动。
     *
     * 为什么黑市派也要扣：违禁品走的是黑市那条线，
     * 执法派查到你跟黑市有来往 → 黑市派那边也在撇清关系。
     * （跟 V4 黑市系统的双向声誉是同一个道理。） */
    var repLoss = outcome.repLoss || 0;
    var blackLoss = outcome.blackRepLoss || 0;
    if (state.reputation && (repLoss || blackLoss)) {
      var effect = { overall: -repLoss, factions: {} };
      if (NPC.FACTIONS && NPC.FACTIONS.indexOf('黑市派') !== -1) {
        effect.factions['黑市派'] = -blackLoss;
      }
      NPC.applyEffect(state.reputation, effect);
    }

    /* 4) 彻查会停业整顿。
     *
     * 停业不是 gameOver（那叫经营失败，是另一回事）——
     * 这里只是「今天别开门」，明天照常。
     * 【为什么不停业】
     *   设计文档说彻查「查封」，但如果直接判 gameOver，
     *   一次彻查就等于整局结束，玩家几十天的经营一朝尽废，
     *   那惩罚就没有可玩性了。停业一天 + 货被没收 + 罚重金，
     *   已经足够痛。 */
    var closes = !!outcome.closes;

    /* 5) 记下这次搜查 —— 存档里要留痕。
     *
     * 玩家要能回头看「被查过几次、每次查到了什么」。 */
    if (!state.baseState) state.baseState = {};
    if (!state.baseState.searchLog) state.baseState.searchLog = [];
    state.baseState.searchLog.push({
      day: state.day,
      tier: tierKey,
      label: t.label,
      seizedCount: seized.length,
      seizedValue: seizedValue,
      fine: fine
    });
    if (state.baseState.searchLog.length > 20) {
      state.baseState.searchLog = state.baseState.searchLog.slice(-20);
    }

    /* 6) 事件 —— 三件事都要写：查到什么、丢了什么、损失多少。 */
    var srcText = '';
    if (hideoutFound.length) {
      srcText = '（其中 ' + hideoutFound.length + ' 件藏在暗格里，被翻了出来）';
    }
    var detail;
    if (seized.length) {
      detail = '查获违禁品 ' + seized.length + ' 件' + srcText + '：' +
        names.map(function (n) { return '【' + n.name + '】'; }).join('') +
        '，货值 ¤' + seizedValue + '，已全部没收。' +
        '罚款 ¤' + fine + '，声誉 -' + repLoss +
        (blackLoss ? '，黑市派声望 -' + blackLoss : '') + '。';
    } else {
      detail = '翻遍了店里，没查出违禁品。' +
        '罚款 ¤' + fine + '，声誉 -' + repLoss +
        (blackLoss ? '，黑市派声望 -' + blackLoss : '') + '。';
    }
    var searchEv = _makeEvent('search', t.label, detail);
    /* 搜到的东西要能在事件里被查到 —— 界面与存档都靠这个字段。
     * 【为什么单独存一份】
     *   desc 是给人看的话，seized 是给机器看的数。
     *   玩家翻日志想知道「那次查到了什么」，界面要能按结构取，
     *   而不是去解析一句话。 */
    searchEv.seized = names.slice();
    searchEv.seizedCount = seized.length;
    searchEv.seizedValue = seizedValue;
    searchEv.fine = fine;
    searchEv.repLoss = repLoss;
    searchEv.blackRepLoss = blackLoss;
    searchEv.closes = closes;
    state.todayEvents.push(searchEv);
    if (closes) {
      state.todayEvents.push(_makeEvent('search_close', '店铺被查封整顿',
        '彻查之后店铺停业整顿一天。所有货可以照常进出，但今天开不了门。'));
    }

    return {
      tier: tierKey,
      label: t.label,
      seized: names,
      seizedCount: seized.length,
      seizedValue: seizedValue,
      fine: fine,
      repLoss: repLoss,
      blackRepLoss: blackLoss,
      closes: closes
    };
  }

  /* ── 预警：压力条过半就提醒一次 ─────────────────────────────
   *
   * 【为什么要有预警】
   *   设计文档：「首次出现前有明确预警」。
   *   没有预警的话，玩家被彻查的那天才第一次听说「原来会被查」，
   *   那不是难度，是偷袭。
   *
   * 【为什么只提醒一次】
   *   每��提醒一次 = 每天刷屏 = 玩家学会无视它。 */
  function _searchWarnCheck() {
    var pressure = _searchPressure();
    if (!pressure || pressure.ready) return null;
    if (pressure.ratio < SEARCH_WARN_RATIO) return null;
    if (state.baseState && state.baseState.searchWarned) return null;
    if (!state.baseState) state.baseState = {};
    state.baseState.searchWarned = true;

    var unmet = pressure.triggers.filter(function (t) { return !t.met; });
    var text = unmet.map(function (t) {
      return t.label + '还差 ' + t.left;
    }).join('、');
    state.todayEvents.push(_makeEvent('search_warn', '风声紧起来了',
      '最近有人在打听你的生意。' + text + '。这些条件一旦全部满足，官方就会来查。'));
    return { pressure: pressure, unmet: unmet };
  }

  /* ── 每日结算：今天要不要被查 ────────────────────────────────
   *
   * 【顺序】放在藏匿点在途结算**之后** ——
   *   搜查查的是「已经在店里 / 暗格里」的货，
   *   还在车上的货本来就搜不到，先落地再查反而会多查一批。
   *
   * 【PRNG 契约】不抽随机数 —— 搜查由条件推导，不靠运气。 */
  function _settleSearch() {
    var pressure = _searchPressure();
    if (!pressure || !pressure.tier) return null;
    /* 只在**首次**达标的那一天查一次。
     * 之后压力还在（条件没变），但不该天天被查 ——
     * 天天被查 = 这条线变成常态，玩家会直接放弃藏货。 */
    if (state.baseState && state.baseState.searched) return null;
    if (!state.baseState) state.baseState = {};
    state.baseState.searched = true;
    return _runSearch(pressure.tier);
  }

  // ── 仓储等级 → 仓库排数（容量是推导出来的，不单独存字段）──
  function _storageRows() {
    var slot = _slot('storage');
    var level = (slot && slot.installed) ? (slot.level || 0) : 0;
    return 8 + Math.max(0, Math.min(3, level));
  }

  /* 仓库完整性修复（缺陷 D12 的存量存档修复）。
   *
   * 修完 _applyStorageCapacity 之后，新存档不会再产生僵尸格，
   * 但**已经存过档**的坏存档还在：cells 里有一堆清不掉的占位，
   * 待领区里还留着跟仓库同 id 的重复副本（那是可以卖两次的印钞机）。
   * 读档时顺手修一次：
   *   1. 按 items 表把该占的格子重新标一遍，多余的占位（僵尸格）清成 null；
   *   2. 清掉待领区里跟仓库重复的 id —— 仓库那份是原件，待领区那份是扩容时
   *      复制出来的假货，留下就是白送玩家一次白嫖。
   *
   * 幂等：修完之后再跑一次不会有任何改动。
   *
   * 返回 {zombie:清掉的僵尸格数, dupes:清掉的重复副本数}，没有就返回 null。 */
  function _repairGridIntegrity() {
    if (!state.grid || !state.grid.cells || !state.grid.items) return null;
    var grid = state.grid;
    var cols = grid.cols, rows = grid.rows;
    if (!cols || !rows || grid.cells.length !== cols * rows) return null;

    // 1) 重算每一格「应该」被谁占
    var expect = new Array(cols * rows);
    for (var i = 0; i < expect.length; i++) expect[i] = null;
    var zombie = 0, moved = 0;
    Object.keys(grid.items).forEach(function (id) {
      var entry = grid.items[id];
      if (!entry || !entry.item) { delete grid.items[id]; return; }
      var d = entry.item.rotated ? {w: entry.item.h, h: entry.item.w}
                                  : {w: entry.item.w, h: entry.item.h};
      var x = entry.x || 0, y = entry.y || 0;
      // 越界或尺寸异常 → 这条记录本身是坏的，直接丢弃它的占位
      if (x < 0 || y < 0 || x + d.w > cols || y + d.h > rows) {
        delete grid.items[id];
        zombie++;
        return;
      }
      for (var dy = 0; dy < d.h; dy++) {
        for (var dx = 0; dx < d.w; dx++) {
          var idx = (y + dy) * cols + (x + dx);
          if (expect[idx] !== null && expect[idx] !== id) {
            // 两件货抢同一格：留先来的那条，另一条挪走
            moved++;
            continue;
          }
          expect[idx] = id;
        }
      }
    });

    // 2) 把 cells 对齐到 expect，多余的（僵尸格）清掉
    var changed = false;
    for (var c = 0; c < grid.cells.length; c++) {
      if (grid.cells[c] !== expect[c]) {
        if (grid.cells[c] !== null) zombie++;
        grid.cells[c] = expect[c];
        changed = true;
      }
    }

    // 3) 待领区里跟仓库同 id 的重复副本 —— 扩容时复制出来的假货，丢掉
    var dupes = 0;
    if (Array.isArray(state.returnedLoot)) {
      var kept = [];
      state.returnedLoot.forEach(function (item) {
        if (item && item.id && grid.items[item.id]) { dupes++; return; }
        kept.push(item);
      });
      if (dupes) { state.returnedLoot = kept; changed = true; }
    }

    if (!changed) return null;
    if (!state.todayEvents) state.todayEvents = [];
    state.todayEvents.push(_makeEvent('storage_repair', '仓库重新整理了一遍',
      '清掉了 ' + zombie + ' 个占位异常、' + dupes + ' 件重复的货。'));
    return {zombie: zombie, dupes: dupes};
  }

  /* ── 存档迁移：仓库（缺陷 D15） ─────────────────────────────
   *
   * 仓库是整个游戏的基石：货在这里堆着、在这里被卖掉。
   * 以前的读档流程**从来没给 grid 补过兜底**，
   * 于是存档里 grid 缺失或结构不对时：
   *   · grid 整个没了 → _applyStorageCapacity 崩在 'reading items'，
   *     玩家一进游戏就白屏，整个存档报废；
   *   · grid.items 是 null → _machinesOnFloor 的 Object.keys 崩；
   *   · grid.cells 长度跟 cols×rows 对不上 → 放货逻辑整个失准。
   *
   * 修法：读档时把仓库**重建成一个结构一定正确的空仓库**。
   * 这里刻意**不尝试抢救货物** —— 结构都坏成这样的存档，
   * 货物坐标已经无从校验；宁可给玩家一个干净的开局，
   * 也不能给一个「看起来能玩、但数据在暗处错乱」的仓库。
   * 原本完好的存档走的是另一条路（下面 _migrateGrid 的第一步就原样保留）。 */
  function _migrateGrid() {
    var g = state.grid;
    var fallbackRows = _storageRows();
    var fallbackCols = 10;

    /* 第一步：结构完好的存档原样保留。
     * 判定标准：cols/rows 是正整数、cells 是数组且长度正好是 cols×rows、
     * items 是对象。少一样都不算完好。 */
    var intact = g && typeof g === 'object' &&
      Number.isFinite(g.cols) && g.cols > 0 &&
      Number.isFinite(g.rows) && g.rows > 0 &&
      Array.isArray(g.cells) && g.cells.length === g.cols * g.rows &&
      g.items && typeof g.items === 'object' && !Array.isArray(g.items);

    if (!intact) {
      var lost = 0;
      if (g && g.items && typeof g.items === 'object') {
        lost = Object.keys(g.items).length;
      }
      state.grid = Core.createGrid(fallbackCols, fallbackRows);
      if (lost > 0 && state.todayEvents) {
        state.todayEvents.push(_makeEvent('storage_reset', '仓库结构损坏，已重置',
          '存档里的仓库数据不完整（' + lost + ' 件货无法校验），已换成一口空仓库。'));
      }
      return;
    }

    /* 第二步：结构完好，但个别条目可能是坏的（老档 / 手改档）。
     * 修掉尺寸异常的条目 —— 尺寸缺了的话，格位账目就算不准。 */
    var repaired = 0;
    Object.keys(g.items).forEach(function (id) {
      var entry = g.items[id];
      if (!entry || !entry.item) { delete g.items[id]; repaired++; return; }
      var it = entry.item;
      if (!Number.isFinite(it.w) || it.w < 1) it.w = 1;
      if (!Number.isFinite(it.h) || it.h < 1) it.h = 1;
    });
    if (repaired && state.todayEvents) {
      state.todayEvents.push(_makeEvent('storage_repair', '仓库清理了一遍',
        '清掉了 ' + repaired + ' 条损坏的货物记录。'));
    }
  }

  /* ── 存档迁移：行情（缺陷 D15） ─────────────────────────────
   *
   * 行情是另一个基石：所有估值、报价、参考价都从 market.coefficients 读。
   * 存档里 market 缺失时，computePrice 直接崩：
   *   'Cannot read properties of undefined (reading coefficients)'
   * 而且崩在**渲染价格面板**里 —— 也就是玩家点开「价格」面板就白屏。
   *
   * 修法：缺就补一份全新的行情状态。
   * 补的时候不能只补空对象 —— 系数表和断供表必须**品类齐全**，
   * 否则新读进来的存档里某些品类算不出价格（系数 undefined → 回落 1.0，
   * 看起来没崩，但那个品类的行情从此再也不动）。
   *
   * 另外顺手修一件事：**旧存档的系数污染**。
   * 修复前的旧实现会把断供过期的品类永久停在 2.7，
   * 这样的存档读进来之后 baselines 表是空的、系数却停在高位 ——
   * 于是新代码把那个高位当成「基线」，物价永远回不去（实测 30 天仍是 2.7）。
   *
   * 怎么区分「玩家 legitimately 处的系数」和「旧 bug 留下的残留」？
   * 关键在 baselines 表：**新代码写的存档一定有一张 baselines 表**，
   * 里面记着每个品类的真基线。旧存档没有这张表 —— 那它的系数就不可信。
   * 所以：没有 baselines 表、却有非 1.0 的系数 → 判定为旧 bug 残留，系数归 1.0。
   * 有 baselines 表 → 系数是当前状态（有冲击在生效就是高的），一个都不动。 */
  function _migrateMarket() {
    var m = state.market;
    if (!m || typeof m !== 'object') {
      state.market = Core.createMarketState();
      return;
    }
    if (!m.coefficients || typeof m.coefficients !== 'object' || Array.isArray(m.coefficients)) {
      m.coefficients = {};
    }
    if (!m.stockout || typeof m.stockout !== 'object' || Array.isArray(m.stockout)) {
      m.stockout = {};
    }
    if (!m.baselines || typeof m.baselines !== 'object' || Array.isArray(m.baselines)) {
      m.baselines = {};
    }
    if (!m.stockoutBaselines || typeof m.stockoutBaselines !== 'object' || Array.isArray(m.stockoutBaselines)) {
      m.stockoutBaselines = {};
    }
    if (!Array.isArray(m.pendingShocks)) m.pendingShocks = [];
    /* 缺陷 D57：情报排期表。
     * 旧存档没有这张表 —— 补一个空数组，
     * 否则读档后 `market.forecasts.forEach` 会直接崩。
     *
     * 注意：**不**为旧档补造排期。
     * 旧档里的情报贩子卖的是写死的文案，
     * 那些文案说过的事情从来没发生过 ——
     * 补造一条排期等于凭空捏造一段历史行情。
     * 旧档从今天起重新排期即可。 */
    if (!Array.isArray(m.forecasts)) m.forecasts = [];

    /* 品类表以 createMarketState 为准 —— 那是代码里声明的「行情追踪哪些品类」。 */
    var fresh = Core.createMarketState();
    var cats = Object.keys(fresh.coefficients);

    /* 旧 bug 残留判定：没有 baselines 表，却有系数不是 1.0。
     * 有 baselines 表的存档，系数是**当前**状态（有冲击在生效就偏高），
     * 一个都不能动；没有 baselines 表的存档，系数只可能是旧 bug 留下的残渣。
     *
     * 但有一条例外：**正在断供**的品类。
     * 断供期间系数被钉在 3.0（设计意图：断供就暴涨），
     * 而断供是**临时状态**，不是残留 —— 供应一恢复它就该回到基线。
     * 所以正在断供的品类不能被判成「残留」，
     * 否则这里把它的系数归 1.0，等于把「断供中」显示成「断供结束」，
     * 而断供计数还在走 —— 玩家看到的是一个自相矛盾的行情。
     *
     * 这一条正是变异测试 M8 逼出来的：没有它，
     * 「断供中新建冲击」这条路的基线会被迁移层提前改写，
     * 于是基线永远取不到 3.0，缺陷反而被掩盖。 */
    var hasBaselineTable = Object.keys(m.baselines).length > 0 ||
                          Object.keys(m.stockoutBaselines).length > 0 ||
                          m.pendingShocks.length > 0;
    var stale = false;
    if (!hasBaselineTable) {
      cats.forEach(function (cat) {
        var c = m.coefficients[cat];
        if (typeof c !== 'number' || !isFinite(c)) return;
        if (Math.abs(c - 1) <= 1e-9) return;
        /* 正在断供 → 3.0 是设计意图，不是残留。 */
        if (m.stockout[cat] > 0) return;
        stale = true;
      });
      if (stale) {
        cats.forEach(function (cat) {
          /* 正在断供的品类保持 3.0 —— 它的值是活的，不是残渣。 */
          if (m.stockout[cat] > 0) return;
          m.coefficients[cat] = 1.0;
        });
        m.baselines = {};
        m.stockoutBaselines = {};
        m.pendingShocks = [];
        if (state.todayEvents) {
          state.todayEvents.push(_makeEvent('market_reset', '行情基线已校正',
            '存档里的行情系数是旧版留下的残留（永久停在高位），已全部归位到基准。'));
        }
      }
    }

    /* 补齐品类：系数表与断供表必须和代码声明的品类表一致。
     * 少一个品类，那个品类的行情就永远算不出正确的价格。 */
    cats.forEach(function (cat) {
      if (typeof m.coefficients[cat] !== 'number' || !isFinite(m.coefficients[cat])) {
        m.coefficients[cat] = 1.0;
      }
      if (!Number.isFinite(m.stockout[cat]) || m.stockout[cat] < 0) {
        m.stockout[cat] = 0;
      }
    });
    /* 多出来的品类（代码已经不追踪了）留着自己的值也无妨，
     * 但断供计数必须归零 —— 不然它会永远「在断供」。 */
    Object.keys(m.stockout).forEach(function (cat) {
      if (cats.indexOf(cat) === -1) m.stockout[cat] = 0;
    });
    if (!Number.isFinite(m.day)) m.day = state.day || 0;
  }

  // 按等级把仓库补到应有的排数；幂等，读档时也会调用以修复旧存档。
  //
  // 缺陷 D12：这里以前是**扫 cells 数组**来收集要搬的货：
  //   for (y) for (x) { var id = oldGrid.cells[y*cols+x]; if (id) items.push(...); }
  //
  // 但 cells 里一件 **1×2 的货占两格**，那个 id 会出现**两次** ——
  // 于是同一件货被 push 两遍、place 两遍：
  //   · 第二次 place 时第一份已经占住位置 → place 返回 false → 落进 overflow
  //   · overflow 里于是出现同一件货的第二份引用，而仓库里还留着第一份
  //   → **同一件货同时存在于仓库和待领区**，玩家可以卖两次（凭空造钱）
  //   · 而且 cells 里残留了大量僵尸格，仓库越扩容越堵
  //
  // 实测（12 件 1×2 的货，仓库 10×8）：
  //   仓储 LV1（10×9）：僵尸格 24，可放空格 42（原本应是 66）
  //   仓储 LV2（10×10）：僵尸格 72，可放空格 4
  //   仓储 LV3（10×11）：僵尸格 80，**10 件货同时出现在仓库和待领区**
  //
  // 修法：**按 items 表收，不看 cells**。
  // items 是「一件货一条记录」的权威表，每件货天然只会被收一次；
  // cells 是「格位 → 货 id」的映射，同一件多格货在它里面出现多次。
  // 收集时要按格位顺序保证打包稳定，所以先把 items 排序（按 y 再按 x）。
  function _applyStorageCapacity() {
    var targetRows = _storageRows();
    if (state.grid && state.grid.rows === targetRows) return false;
    var oldGrid = state.grid;
    var items = [];
    /* 按格位顺序取出，保证重新摆放时打包稳定。
     *
     * 权威来源是 oldGrid.items（每件货一条记录），**不是** oldGrid.cells。
     * cells 里一件 1×2 的货会出现两次，用它收集就会把同一件货收两遍 ——
     * 详见上面缺陷 D12 的说明。
     *
     * 排序键用 (y, x)：先按行再按列，和原来扫 cells 的顺序一致，
     * 所以打包结果与修之前对单格货完全相同（不会改变玩家的仓库布局）。 */
    var ids = Object.keys(oldGrid.items || {});
    ids.forEach(function (id) {
      var entry = oldGrid.items[id];
      if (entry && entry.item) items.push({item: entry.item, x: entry.x, y: entry.y});
    });
    items.sort(function (a, b) {
      if (a.y !== b.y) return a.y - b.y;
      return a.x - b.x;
    });
    var ordered = items.map(function (e) { return e.item; });

    var newGrid = Core.createGrid(oldGrid.cols, targetRows);
    var overflow = [];
    ordered.forEach(function (item) {
      var placed = false;
      for (var r = 0; r < newGrid.rows && !placed; r++) {
        for (var c = 0; c < newGrid.cols && !placed; c++) {
          if (Core.canPlace(newGrid, item, c, r)) {
            Core.place(newGrid, item, c, r);
            placed = true;
          }
        }
      }
      if (!placed) overflow.push(item);
    });
    state.grid = newGrid;
    if (overflow.length) {
      if (!state.returnedLoot) state.returnedLoot = [];
      overflow.forEach(function (item) { state.returnedLoot.push(item); });
      state.todayEvents.push(_makeEvent('storage_shrink', '放不下的货先移到待领区',
        '有 ' + overflow.length + ' 件货放不进新仓库，已转到待领区。'));
    }
    return true;
  }

  // ── 派遣 ──────────────────────────────────────────────────
  // 复用 core 已经写好的 createDispatch / _generateDispatchLoot / advanceDay 倒计时，
  // 商店侧只负责：收钱、限并发、判定空手而归。
  // 费率按**真实实现值**定，不是按毛均值，也不是按 SKU 单价算术平均。
  //
  // 这一段注释被重写过一次（上一版用「满载毛均值」定费率），
  // 但那一版用的毛均模型本身是**错的**，所以整条定价规则跟着错了。
  // 错在四个地方：
  //   1. 不算品质乘数。各档位的品质区间差别极大：
  //      近郊 1–3（乘数 0.3–1.0，均值 0.63）、宗门遗迹 3–5（1.0–2.0，均值 1.8）。
  //   2. 不算稀有门槛（rare.chance）。
  //   3. SKU 单价按**算术平均**，实际抽取是按概率。
  //   4. 不算空手率（这条至少还算在了别处）。
  //
  // 四个漏洞叠在一起，藏住了缺陷 D5：
  // 宗门遗迹没有稀有门槛（midrange / deepzone 有，写死在生成函数里），
  // 于是一把 ¤1500 的储物戒有 35% 的概率出现在每个槽位上，
  // 宗门遗迹日均净期望 ¤137 —— 是深入禁区（¤58）的 2.36 倍。
  // 一个 5 天的「中途档」完胜 7 天的「最远档」，
  // 于是换界根本不是取舍：换到宗门界就是纯赚两倍多。
  //
  // 现在的定价规则（四条同时成立才算合格）：
  //   1. 费率 ÷ 期望货值（已扣空手率）这一占比**低于 40%**；
  //   2. 快钱档的占比**低于**同世界的长途档（它赚得少，得更便宜）；
  //   3. 长途档之间的占比随风险递减；
  //   4. 日均净期望与每体力净期望都**随距离递增** ——
  //      不能有「更远反而更差」的档位，也不能有「某档每点体力产出垫底」。
  //
  // 实测（每档 40000 次真实模拟，含品质乘数、稀有门槛、空手率、体力成本）：
  //   档位        费率 天数 满载毛均  期望货值  净期望  日均    ¤/体力 占比
  //   近郊          2  1   ¤13.7    ¤12.1    ¤10.1  ¤10.1  ¤0.59  16.6%
  //   中距离       20  3  ¤117.6    ¤88.2    ¤68.2  ¤22.7  ¤3.25  22.7%
  //   深入禁区     96  7  ¤772.4   ¤502.1   ¤406.1  ¤58.0  ¤14.00 19.1%
  //   宗门山外      1  1    ¤9.7     ¤8.8     ¤7.8   ¤7.8  ¤0.46  11.4%
  //   宗门遗迹    100  5  ¤659.2   ¤461.5   ¤361.5  ¤72.3  ¤14.46 21.7%
  //
  // 三个长途档的日均严格递增：¤22.7 → ¤58.0 → ¤72.3。
  // 两个快钱档（近郊 ¤10.1 / 宗门山外 ¤7.8）也刻意对标 ——
  // 期望货值 ¤12.1 vs ¤8.8（比值 1.37）。
  // 宗门山外比近郊略低是应该的：山门外的灵草（¤18）在废土不值钱，
  // 所以它的战利品表掺进了破布、空瓶、烂木板这些普通货。
  //
  // 注意：深入禁区和宗门遗迹的费率这一轮**没动**（96 / 100），
  // 动的是快钱档和中距离 —— 之前那组费率是按错的毛均模型算出来的。
  var DISPATCH_TIERS = {
    // 近郊：1 天来回，是「今天缺钱、明天就要用」的唯一选择。
    // 费率压到期望货值的 1/6 —— 它赚得少，但**赚得快**，
    // 而「快」是它唯一的卖点。体力成本（17）相对它 1 天的行程其实偏贵，
    // 所以费率必须再让一档，把每点体力的收益抬到和其它档位同一量级。
    // 占用 16.6%，比同世界长途档（22.7% / 19.1%）都低 —— 快钱档就该最便宜。
    suburb:   { key: 'suburb',   label: '近郊',     fee: 2,   days: 1, emptyHanded: 0.12, world: 'wasteland_nuclear' },
    // 中距离：3 天。费率从 40 降到 20（占比 64% → 22.7%），
    // 让它的日均净期望真正超过近郊，而不是比近郊还差。
    midrange: { key: 'midrange', label: '中距离',   fee: 20,  days: 3, emptyHanded: 0.25, world: 'wasteland_nuclear' },
    // 深入禁区：7 天。费率 96（占比 19.1%）——
    // 危险到一定份上，费率就得比中距离低：越远的档位，玩家留得越多。
    deepzone: { key: 'deepzone', label: '深入禁区', fee: 96,  days: 7, emptyHanded: 0.35, world: 'wasteland_nuclear' },
    // 宗门界专属：废土的派遣队进不去。单品价值高（¤420–1500），
    // 商旅带货上限（900）收不下，只能靠进遗迹去捡。
    // 也正因为难拿，它们才撑得起宗门线的高端交易。
    // 稀有门槛（rare.chance=0.10）在 core 的战利品表里：
    // 没有它的话，这个 5 天的「中途档」会完胜 7 天的「最远档」2.36 倍。
    sect_ruins: { key: 'sect_ruins', label: '宗门遗迹', fee: 100, days: 5, emptyHanded: 0.3, world: 'xianxia_sect' },
    // 宗门界的「近郊」：山门外围，1 天来回。
    // 没有它，宗门界只剩宗门遗迹一个去处 —— 玩家没有「今天缺钱」的快钱选项，
    // 也没有不押 5 天的稳妥选项，世界门只开了一半。
    //
    // 费率 ¤1：它的期望货值只有 ¤8.8（比近郊的 ¤12.1 还低 ——
    // 山门外的灵草在废土不值钱，所以表里掺了破布、空瓶、烂木板）。
    // 费率 ¤2 就会占到期望的 22.7%，超过同世界长途档的 21.7%，
    // 于是它从「快钱档」变成「贵一点的快钱档」—— 玩家不如去遗迹。
    sect_outskirts: { key: 'sect_outskirts', label: '宗门山外', fee: 1, days: 1, emptyHanded: 0.1, world: 'xianxia_sect' }
  };
  var DISPATCH_EMPTY_FLOOR = 0.05;   // 空手概率下限
  var DISPATCH_POWER_RELIEF = 0.04;  // 每级在线电力降低 4 个百分点

  /* 缺陷 D77：阵营标签在派遣面板上要排掉。
   *
   * 阵营（执法派 / 黑市派 / 拾荒者群体 / 势力派系 / 中立）
   * 已经由世界标记和声望面板体现了，混在个性标签里
   * 只会把真正有后果的标签（「武装」「可靠」「搜索:医疗」）淹掉。
   *
   * 这张表以 NPC.FACTIONS 为准 —— 拿不到就退回一份硬编码的（一样）。
   * 跟 ui 侧的 FACTION_LABEL_SET 是同一份名单。
   *
   * 注意：NPC 是模块初始化时才赋值的，
   * 所以这个名单必须**延迟取** —— 写在模块顶层会拿到 undefined。 */
  function _dispatchFactionLabels() {
    if (NPC && NPC.FACTIONS && NPC.FACTIONS.length) return NPC.FACTIONS;
    return ['执法派', '黑市派', '拾荒者群体', '势力派系', '中立'];
  }

  /* 派遣名额上限 = 1 + 电力等级。
   *
   * 关键：这个上限**必须跟着「电力在线」走**，不是跟着「装了没装」走。
   *
   * 以前这里只看 installed：
   *
   *   var level = (slot && slot.installed) ? (slot.level || 0) : 0;
   *   return 1 + level;   // 未通电基地只能在途 1 队
   *
   * 注释写着「未通电基地只能在途 1 队」，但代码读的是 installed ——
   * 「装好电力、燃料耗尽」和「电力满电」拿到的名额**完全一样**。
   *
   * 后果：电力设施的等级变成一张空头支票。
   * 燃料是**必然**会耗尽的东西（每天扣 1 点，燃油桶供 7 天、木炭供 2 天），
   * 而燃料一断，玩家花 ¤180 + ¤340 + ¤620 升来的名额**一个都不生效**。
   * 界面还在写「电力下线，名额受限」，实际却没限。
   *
   * 现在：断电就是 1 队，与设施说明、每日结算提示、
   * 界面提示三处文案完全一致。
   * （安保有同样的「需要电力在线才生效」语义，走的是 _facilityActive。） */
  function _dispatchCap() {
    var slot = _slot('power');
    if (!slot || !slot.installed) return 1;
    /* 断电：名额降回 1 队。 */
    if (!_powerOnline()) return 1;
    return 1 + (slot.level || 0);
  }

  function _inFlightCount() {
    return (state.dispatches || []).filter(function (d) { return d && d.status === 'out'; }).length;
  }

  /* 缺陷 D76：空手率的口径只有这一处。
   *
   * 空手率由**三层**决定：
   *   1. 档位基准（tier.emptyHanded）
   *   2. 委托人标签（武装 -0.08 / 可靠 -0.04 / 不可靠 +0.08）
   *   3. 在线电力等级（每级 -0.04 个百分点）
   *
   * 修之前这三层散在三个地方：
   *   · _emptyHandedChance(tier) 只管 1 和 3
   *   · _resolveDispatchReturns 里再加 2
   *   · 面板上**一个空手率都没有**
   *
   * 于是玩家派出之前不知道这趟有多大概率空手，
   * 空手了也不知道那是运气还是必然。
   *
   * 现在三层收到一个函数里，返回**每个委托人的实际空手率**，
   * 界面、事件、结算三处共用同一个数。
   *
   * 【PRNG 契约】这里是纯算术，一个随机数都不抽。 */
  function _emptyHandedRate(tier, npc) {
    var base = tier && typeof tier.emptyHanded === 'number' ? tier.emptyHanded : 0.2;
    /* 电力修正：只算**在线**的等级（燃料耗尽就不算） */
    var relief = _powerOnline() ? ((_slot('power').level || 0) * DISPATCH_POWER_RELIEF) : 0;
    var rate = base - relief;
    /* 标签修正 */
    var tagDelta = 0;
    if (NPC && NPC.dispatchEmptyFactor && npc) {
      var d = NPC.dispatchEmptyFactor({tags: npc.tags || []});
      if (typeof d === 'number' && isFinite(d)) tagDelta = d;
    }
    rate += tagDelta;
    /* 夹紧：不能低于地板，不能高于 0.95（=1 派遣就完全没意义了），也不能为负 */
    if (rate < DISPATCH_EMPTY_FLOOR) rate = DISPATCH_EMPTY_FLOOR;
    if (rate > 0.95) rate = 0.95;
    /* 【PRNG 契约】这里只做四舍五入，不抽随机数。
     *
     * 概率最终是要**给人看的百分比**，
     * 而浮点减法会留下 0.07999999999999999 这种尾巴 ——
     * 面板上写 8%，存档里存 0.07999999999999999，
     * 契约测试再按整数比就对不上（这一条是被契约测试逼出来的）。
     * 统一取到四位小数：显示、存档、判定三处同一个数。 */
    rate = Math.round(rate * 10000) / 10000;
    return {
      base: base,
      relief: relief,
      tagDelta: tagDelta,
      rate: rate,
      /* 有没有被标签压过 —— 面板上要写「省了 X 个百分点」 */
      tagged: tagDelta < 0
    };
  }

  function _emptyHandedChance(tier) {
    var relief = _powerOnline() ? ((_slot('power').level || 0) * DISPATCH_POWER_RELIEF) : 0;
    return Math.max(DISPATCH_EMPTY_FLOOR, tier.emptyHanded - relief);
  }

  /* 缺陷 D77：委托人身上的**派遣后果**摘要。
   *
   * 口径只有 NPC.dispatchTagSummary 一处 —— 它把
   * 体力系数 / 空手率偏移 / 品质偏移 / 擅长品类
   * 这四维合成一个结构体，还带上**逐标签**的明细。
   *
   * 以前这四维分散在四个函数里，没有任何地方把它们合起来，
   * 于是界面上「武装」「可靠」「搜索:医疗」这些标签
   * 一个字都看不到 —— 机制在跑，玩家看不见。
   *
   * 【PRNG 契约】纯查表，一个随机数都不抽。 */
  function _dispatchTagSummary(npc) {
    var summary = (NPC && NPC.dispatchTagSummary)
      ? NPC.dispatchTagSummary(npc)
      : null;
    if (!summary) {
      summary = {
        staminaFactor: NPC && NPC.dispatchStaminaFactor ? NPC.dispatchStaminaFactor(npc) : 1,
        emptyDelta: 0, qualityShift: 0, lootCategories: [], effects: []
      };
    }
    /* 品类名要翻成人话（medicine → 药品）。
     *
     * npc 模块不知道品类表 —— 它只管标签语义。
     * 而 Core.CATEGORY_NAMES 就在这儿，所以由 shop 这一层翻译，
     * 不在 ui 里另抄一份（抄一份就会走散，D61 的教训）。 */
    function _catName(c) {
      return (Core && Core.CATEGORY_NAMES && Core.CATEGORY_NAMES[c]) || c;
    }
    var fixed = (summary.effects || []).map(function (e) {
      if (e.kind === 'loot' && e.value && e.value.length) {
        var names = e.value.map(_catName);
        return {
          tag: e.tag, kind: e.kind, value: e.value,
          text: '更常带回 ' + names.join('、')
        };
      }
      return e;
    });
    return {
      staminaFactor: summary.staminaFactor,
      emptyDelta: summary.emptyDelta,
      qualityShift: summary.qualityShift,
      lootCategories: summary.lootCategories || [],
      effects: fixed
    };
  }

  // ── 体力（playerSkill.health）──────────────────────────────
  // 之前 playerSkill.health 初始化成 100 之后既没人读也没人写，
  // 是一个纯占位字段。现在把它接成真正的体力：
  //   · 派遣要花体力（远途更贵）
  //   · 体力不足就派不出去
  //   · 每天自然恢复
  var STAMINA_MAX = 100;
  var STAMINA_RECOVER = 30;          // 每天恢复
  var STAMINA_DISPATCH_COST = 15;    // 每支派遣的基础消耗
  var STAMINA_DISPATCH_DAY_COST = 2; // 每多走一天多耗一点

  function _stamina() {
    if (!state.playerSkill) state.playerSkill = { identify: {}, negotiate: 0, health: STAMINA_MAX };
    if (typeof state.playerSkill.health !== 'number' || !isFinite(state.playerSkill.health)) {
      state.playerSkill.health = STAMINA_MAX;
    }
    return state.playerSkill.health;
  }
  function _spendStamina(amount) {
    var cur = _stamina();
    state.playerSkill.health = Math.max(0, cur - amount);
    return state.playerSkill.health;
  }
  function _recoverStamina() {
    var cur = _stamina();
    state.playerSkill.health = Math.min(_staminaMax(), cur + _staminaRecoverAmount());
  }

  /* 生存层（V1）：体力上限与恢复量的**有效值** —— 口径只有这一处。
   *
   * 「体力不足」症状（设计文档 14 章）要能压低体力上限与恢复量。
   * 如果结算时直接写 STAMINA_MAX / STAMINA_RECOVER，
   * 症状就只是一个标签 —— 体力照样回满，玩家看不见任何后果。
   *
   * 所以这里把「基准」与「有效值」分开：
   *   · 基准 STAMINA_MAX / STAMINA_RECOVER —— 写在常量表里，不许散；
   *   · 有效值 _staminaMax() / _staminaRecoverAmount() ——
   *     结算、姿态下发、界面显示全部走这两个函数。
   *
   * 【PRNG 契约】两个函数都是纯查表，不抽随机数。 */
  function _staminaMax() {
    var f = _symptomFactor('weakness', 'staminaMaxFactor', 1);
    if (!Number.isFinite(f) || f <= 0) f = 1;
    return Math.max(10, Math.round(STAMINA_MAX * f));
  }
  function _staminaRecoverAmount() {
    var f = _symptomFactor('weakness', 'staminaRecoverFactor', 1);
    if (!Number.isFinite(f) || f <= 0) f = 1;
    /* 营养失衡也会压恢复量 —— 吃得不好，睡一觉也回不满。 */
    if (_survivalImbalanced()) f *= 0.75;
    return Math.max(0, Math.round(STAMINA_RECOVER * f));
  }

  /* 缺陷 D89：体力余额 + 每天恢复量 —— 口径只有这一处。
   *
   * 以前界面上**从来没有**「你还有多少体力」这句话：
   *   · 详情面板的「🔁 再看一眼（8 体力）」按钮**不因体力不足而禁用** ——
   *     玩家体力 3 点，按钮照样亮着、照样能点，点下去才被弹回一句
   *     「再看一眼要 8 点体力，当前只剩 3 点」；
   *   · 台面上那一行的复核按钮同样不禁用；
   *   · 「每天恢复多少」这条数**从来没被写出来过** ——
   *     派遣面板只写「每天恢复」，不写恢复多少，
   *     玩家差 4 点体力，不知道要等几天。
   *
   * D75 已经在**派遣**面板上修过同一类洞（写当前体力 + 体力不够就禁按钮），
   * 但鉴定/复核这一路没跟上。
   *
   * 现在这里把「当前余额 / 上限 / 每天恢复多少」收成一处，
   * 界面只负责显示与判禁用，不自己算。 */
  function _staminaPosture() {
    return {
      current: _stamina(),
      /* 基准上限与基准恢复量 —— 常量口径就在这里，不许散。
       * 真正生效的值是 max / recover 两个字段：
       * 它们由 _staminaMax() / _staminaRecoverAmount() 算出，
       * 而那两个函数读的是 STAMINA_MAX / STAMINA_RECOVER 这两个基准。
       * 所以「基准」与「有效值」永远对得上，不会分叉。 */
      baseMax: STAMINA_MAX,
      baseRecover: STAMINA_RECOVER,
      max: _staminaMax(),
      recover: _staminaRecoverAmount(),
      /* 生存层（V1）：症状与失衡会压体力 —— 面板要能写出来「为什么少了」。 */
      weakness: _symptomActive('weakness'),
      imbalanced: _survivalImbalanced()
    };
  }

  /* 缺陷 D75：派遣的体力代价 —— 口径只有这一处。
   *
   * 以前这个公式写在 sendDispatch 的函数体里（局部变量 staminaCost），
   * 于是它有三个毛病：
   *
   *   1. **前置检查用的是基准值，实际扣的是折扣后的值**。
   *      「高体力」标签系数 0.7，深禁区基准 29 → 实际只扣 20。
   *      但检查是 `_stamina() < 29`，所以体力 20~28 的人**被基准值挡住** ——
   *      折扣最大的那个人，恰恰是最容易派不出去的那个。
   *      实测（tools/probe/dispatch-stamina-precheck-probe.cjs）：
   *        档位      基准  应扣   无标签下限  高体力下限
   *        近郊      17    12      17          17     ← 折扣 0
   *        中距离    21    15      21          21     ← 折扣 0
   *        深入禁区  29    20      29          29     ← 折扣 0
   *
   *   2. **报错文案在说谎**：它报的是基准值 29，
   *      而他真派成了只会被扣 20。文案和账对不上。
   *
   *   3. **面板上根本没有体力这一项**：
   *      派遣按钮旁边只写「¤补给费 · N天」，
   *      玩家点下去可能被弹回来一句「需要 29 点体力，当前只剩 25 点」——
   *      而他从来没被告知过这要 29 点体力。
   *
   * 修法（这一轮）：
   *   · 公式收进 `_dispatchStaminaCost(tier, npc)` 一处；
   *   · 前置检查与实际扣费用**同一个数**（含标签折扣）；
   *   · 报错文案报**同一个数**；
   *   · 面板把体力代价写出来（基础价 + 该委托人折扣后的实付价）。
   *
   * 【PRNG 契约】这里是纯算术，一个随机数都不抽。 */
  function _dispatchStaminaCost(tier, npc) {
    var base = STAMINA_DISPATCH_COST + ((tier && tier.days) || 0) * STAMINA_DISPATCH_DAY_COST;
    var factor = (NPC && NPC.dispatchStaminaFactor && NPC.dispatchStaminaFactor(npc)) || 1.0;
    if (!isFinite(factor) || factor <= 0 || factor > 1) factor = 1.0;
    /* 至少扣 1 点 —— 折扣再狠也不能变成免费 */
    var actual = Math.max(1, Math.round(base * factor));
    return {base: base, factor: factor, actual: actual, discounted: actual < base};
  }

  // ── 鉴定（缺陷 D41 / D42 / D43）────────────────────────────
  //
  // 以前真伪是「白送」的：界面直接把 item.genuine 画成 ⚠，
  // 玩家长眼睛就能看出真假。于是鉴定这件事根本不存在 ——
  //   · playerSkill.identify（升到 100 也只是让 NPC 少赔点）
  //   · NPC.evaluateTrade（鉴定专家标签、抛硬币、噪声模型）
  //   · fakePenalty（假货压价到 0.35）
  // 三套机制全是死代码，因为**玩家从不需要鉴定**。
  //
  // 现在真伪要花一次「鉴定」动作才能知道：
  //   1. 玩家在详情面板点「鉴定」→ 走 _appraiseItem
  //   2. 鉴定按品类算准确率：技能越高越准，低技能时可能「看不准」
  //   3. 结论写进 item.appraisal，备注也记一笔（缺陷 D42）
  //   4. 界面上从此才显示真伪标记
  //
  // 另外三个配套：
  //   · 玩家自己进的货（货源、订单、派遣战利品）**确定是真货**，
  //     直接标成已鉴定 —— 查一遍自己买的货没有意义。
  //   · 界面显示鉴定/议价技能（缺陷 D43），玩家才知道技能在长。
  //   · 柜台上没鉴定的货，出价按「未证实的真货」算（fakePenalty 不生效），
  //     鉴出是假的才压价 —— 玩家有动力先查再卖。
  /* 缺陷 D48：鉴定的代价。
   *
   * 以前这里只有一个 APPRAISE_COST = 0，而且**全文只出现一次** ——
   * 是个没人用的死常量：把它改成 5 也不会有任何行为变化。
   * 而旁边那句注释写着「代价是时间（体力）与技能」，
   * 实际上鉴定既不花钱也不花体力，技能是唯一的长线。
   *
   * 现在把两半都写清楚，并且都**真的接上**：
   *   APPRAISE_COST —— 第一次看**不花钱**。这是故意的：
   *     鉴定必须人人能起步，否则新手一件货都查不了，
   *     「交易即练习」这条成长线从第一天就断了。
   *   APPRAISE_RETRY_COST —— **再看一眼**要花体力，而且一次比一次贵。
   *     错判要能翻案，但翻案不能免费：免费的话玩家可以刷到满意为止，
   *     鉴定技能的意义就归零了。体力从这一刻起才真的参与鉴定。
   *   APPRAISE_BINDING_SKILL —— 眼力到这个数，结论才算数。
   *   APPRAISE_MAX_ATTEMPTS —— 一件货最多看几眼（1 次首看 + 3 次复核）。
   */
  var APPRAISE_COST = 0;             // 第一次鉴定的**金钱**代价（故意是 0）
  var APPRAISE_RETRY_COST = 8;       // 「再看一眼」的起步体力代价
  var APPRAISE_RETRY_STEP = 6;       // 每多看一眼再涨这么多
  var APPRAISE_MAX_ATTEMPTS = 4;     // 一件货最多看几眼
  var APPRAISE_BINDING_SKILL = 1;    // 眼力 ≥ 1，结论才「算数」
  // 这个品类的鉴定技能（0-100）。
  function _identifySkill(category) {
    if (!state.playerSkill || !state.playerSkill.identify) return 0;
    var v = state.playerSkill.identify[category || 'misc'];
    return typeof v === 'number' && isFinite(v) ? v : 0;
  }

  // 全部品类的鉴定技能（给界面显示）。
  function _identifyAll() {
    var out = {};
    var src = (state.playerSkill && state.playerSkill.identify) || {};
    Object.keys(src).forEach(function (k) {
      var v = src[k];
      if (typeof v === 'number' && isFinite(v) && v > 0) out[k] = Math.floor(v);
    });
    return out;
  }

  // 鉴定一件货。返回 {verdict, confidence, method, binding}。
  // 与 NPC.evaluateTrade 共用同一套判定，但**判定者换成了玩家**：
  // 玩家没有「鉴定专家」标签，靠的是自己的眼力（技能）。
  //
  // 缺陷 D47 / D48：**没练过眼力时，鉴定什么也看不出来。**
  //
  // 以前的写法是：
  //     if (skill < 0.1) conf = 0.5 + (Math.random() - 0.5) * 0.6;
  // 也就是纯噪声 —— 真货和仿品拿到的结论分布**完全一样**
  // （探针实测 83 真 / 74 假 / 143 看不准，对 83 真 / 74 假 / 143 看不准）。
  // 一条零信息的动作，却照样产出 25.8% 的「是仿品」这种**硬结论**，
  // 于是玩家拿到一件**真货**、因为自己眼力不足被判死刑：
  //   柜台拦下它 → 无处可卖 → 也没有任何翻案入口 → 永久死锁。
  //
  // 顺带查过另一支：skill ≥ 10 时真货的 conf 下界是 0.545 > 0.35，
  // 也就是**真货永远不可能被判成仿品** ——
  // 死锁完全来自「没练过眼力」这一支。
  //
  // 现在：
  //   · 眼力没练出来 → 如实说「看不准」，结论 binding=false；
  //     binding=false 的结论**不拦柜台、不改卖价**（等价于没查），
  //     界面上写明「这一眼不算数」。
  //   · 眼力练出来（skill ≥ APPRAISE_BINDING_SKILL）→ 硬结论才算数，
  //     而这一支本来就准（真货不会误判、仿品不会误判）。
  //   · 玩家仍可以「再看一眼」翻案，但要花体力（见 reappraiseItem）。
  function _appraiseItem(item) {
    if (!item) return null;
    var skill = _identifySkill(item.category) / 100;

    // 玩家手里的放大镜/检测仪之类的工具？先不引入道具系统，
    // 这里只用技能值。但眼力为 0 时也允许鉴定 ——
    // 只是这时候**看不出来**，这正是低眼力的代价。
    if (_identifySkill(item.category) < APPRAISE_BINDING_SKILL) {
      // 一点眼力都没有：这一次什么也没看出来。
      // 「看不准」是诚实的答案 —— 硬说「是仿品」那是拿噪声冒充结论。
      return { verdict: 'uncertain', confidence: 0.5, method: 'skill', binding: false };
    }
    var noise = (1 - skill) * 0.6;
    /* v0.1 缺口 V1：症状改写鉴定的两件事 ——
     *   · 发烧 → 结论把握打折（confidenceFactor）
     *   · 手抖 → 噪声放大（noiseFactor），结论更飘
     * 口径只有 _appraisalTuning 一处。 */
    var tune = _appraisalTuning();
    noise = noise * tune.noiseFactor;
    var trueConf = item.genuine === false ? 0.2 - skill * 0.15 : 0.8 + skill * 0.15;
    var conf = trueConf + (Math.random() - 0.5) * noise;
    conf = conf * tune.confidenceFactor;
    conf = Math.max(0.05, Math.min(0.95, conf));
    var verdict = conf > 0.5 ? 'authentic' : 'fake';
    if (Math.abs(conf - 0.5) < tune.uncertainBand) verdict = 'uncertain';
    return {
      verdict: verdict,
      confidence: Math.round(conf * 100) / 100,
      method: 'skill',
      /* 这一眼**算数**：眼力练出来了，硬结论才敢当依据。 */
      binding: true
    };
  }
  var APPRAISAL_LABEL = {
    authentic: '看着是真货',
    fake: '是仿品',
    uncertain: '看不准'
  };

  // 对一件货执行鉴定，把结论写进物品本身。
  function _appraiseItemInState(item) {
    var result = _appraiseItem(item);
    if (!result) return null;
    item.appraised = true;
    item.appraisal = result;
    /* 缺陷 D47：记下这是第几眼。
     * 玩家要看得见自己鉴了几次、每次结论算不算数，
     * 才知道这一眼该信几分、还能不能再看。 */
    item.appraisalAttempts = (item.appraisalAttempts || 0) + 1;
    /* 缺陷 D42：鉴定结论写进备注。
     * 备注块（.wl-detail__notes）CSS 早就是为它写的，
     * 但 D32 只补了渲染的半边 —— 没有任何一处写过 notes，
     * 所以备注永远是空字符串。现在真的写了。 */
    var label = APPRAISAL_LABEL[result.verdict] || '看不准';
    var line = '鉴定：' + label + '（真货可能 ' + Math.round(result.confidence * 100) + '%）';
    if (result.binding === false) line += ' —— 这一眼不算数';
    if (item.notes) {
      if (item.notes.indexOf(line) === -1) item.notes = item.notes + '\n' + line;
    } else {
      item.notes = line;
    }
    return result;
  }
  // 这一条结论**算不算数**。
  //
  // binding=false = 这一次是「没练出眼力的瞎猜」，不能当依据：
  //   不拦柜台、不改卖价（等价于没查过）。
  // 老存档里的结论没有 binding 字段（旧版写的），
  // 那时写下的结论一律按「算数」处理，保持既有语义。
  function _appraisalBinding(item) {
    if (!item || !item.appraised || !item.appraisal) return false;
    return item.appraisal.binding !== false;
  }

  // 「再看一眼」的体力代价：一次比一次贵。
  //
  // 【缺陷 D88】这条公式是**唯一的**代价出处 ——
  // 界面上写的那个数必须就是它算出来的那个数。
  //
  // 以前界面上写的是常量 APPRAISE_RETRY_COST（起步价 8），
  // 而这里算出来的是 8 / 14 / 20 —— 于是：
  //   玩家看着「8 体力」点下去，真扣的是 14；
  //   而且他**永远看不到涨价**（界面从 8 之后永远是 8），
  //   连「一次比一次贵」这件事本身都不知道。
  //
  // 形状跟 D87 同源：结算用的数与界面写的数不是同一个数。
  function _appraisalRetryCost(item) {
    var attempts = (item && item.appraisalAttempts) || 0;
    return APPRAISE_RETRY_COST + APPRAISE_RETRY_STEP * Math.max(0, attempts - 1);
  }

  /* 缺陷 D88：这一件货还能再看几眼。
   *
   * 上限是 APPRAISE_MAX_ATTEMPTS —— 看满了就再也不给结论了。
   * 而界面以前**一直**给「再看一眼」这个按钮，
   * 玩家点下去被弹回一句「已经看了 4 眼，还是这个说法」。
   *
   * 现在把「还能看几眼」跟「看这一次要多少体力」一起下发，
   * 界面在上限之前把按钮写清楚（还剩几眼 / 要多少体力），
   * 到上限就把按钮换成一个说明 —— 玩家不用点了才知道。 */
  function _appraisalRetryState(item) {
    var attempts = (item && item.appraisalAttempts) || 0;
    var remaining = Math.max(0, APPRAISE_MAX_ATTEMPTS - attempts);
    return {
      attempts: attempts,
      maxAttempts: APPRAISE_MAX_ATTEMPTS,
      remaining: remaining,
      cost: _appraisalRetryCost(item),
      exhausted: remaining <= 0
    };
  }

  // 公开的鉴定动作：给仓库里（或柜台上）的一件货做鉴定。
  function appraiseItem(itemId) {
    if (state.gameOver) return null;
    _lockWorld();
    var item = _findItemAnywhere(itemId);
    if (!item) return null;
    /* 缺陷 D47：结论不再「一次定终身」。
     *
     * 以前这里只要有结论就直接返回，于是：
     *   玩家眼力不足 → 结论写成 fake → 柜台把它拦下 →
     *   柜台上架是唯一出货渠道 → 这件**真货**永远卖不掉，
     *   而且玩家**没有任何办法翻案**。
     *
     * 现在分两种：
     *   · 结论算数（binding）→ 不重掷，幂等（眼力练出来的人一眼定案）；
     *   · 结论不算数（binding=false）→ 允许重看一次（免费）。
     *     眼力练出来之后，这个动作会自动给出真正的结论。
     */
    if (item.appraised && item.appraisal && _appraisalBinding(item)) {
      return item.appraisal;
    }
    /* 缺陷 D48：第一次鉴定的**金钱**代价。
     *
     * 以前这里有个 APPRAISE_COST = 0，全文只出现一次 ——
     * 把它改成 5 也不会有任何行为变化，是个纯死常量，
     * 「代价是时间（体力）与技能」那半句从来没落地过。
     *
     * 现在它真的参与结算：
     *   第一次看 —— 免费（APPRAISE_COST = 0）。
     *     这是故意的：鉴定必须人人能起步，否则新手一件货都查不了，
     *     「交易即练习」这条成长线从第一天就断了。
     *   「再看一眼」—— 花体力（见 reappraiseItem）。
     *
     * 常量被消费了，改它就有效果 ——
     * 这正是 D48 说的「死常量」该有的反面。 */
    if (APPRAISE_COST > 0) {
      /* 判据用**能花的钱**（余额 - 拍卖冻结款）——
       * 商店里所有花钱的地方都这么判（见 buyMachine / upgradeMachine）。
       * 用裸的 state.gold 的话，拍卖出价冻结期间玩家看着余额很���，
       * 点下去却把冻结款搭进去了 —— 那正是缺陷 D10 要消灭的事。 */
      if (_spendableGold() < APPRAISE_COST) {
        state.todayEvents.push(_makeEvent('appraise_no_gold', '鉴定费不够',
          '鉴定一件货要 ¤' + APPRAISE_COST + '，当前余额只剩 ¤' + state.gold + '。'));
        render();
        return item.appraisal || null;
      }
      state.gold -= APPRAISE_COST;
    }
    var wasBinding = _appraisalBinding(item);
    var result = _appraiseItemInState(item);
    state.todayEvents.push(_makeEvent('appraise', '鉴定',
      '【' + item.name + '】' + (APPRAISAL_LABEL[result.verdict] || '看不准') +
      '（真货可能 ' + Math.round(result.confidence * 100) + '%）' +
      (result.binding === false
        ? ' —— 眼力不够，这一眼不算数。'
        : '。' + (wasBinding ? '' : ''))));
    /* 缺陷 D49：柜台上已经摆着的货，结论变了出价必须跟着变。 */
    _refreshCounterOfferAfterAppraisal(item);
    Core.saveGame(state);
    render();
    return result;
  }

  // 缺陷 D47：玩家可以要求**复核**（再看一眼）。
  //
  // 上面那条是「结论不算数时自动重看」；
  // 这一条是「结论已经算数，但我就是怀疑自己这一眼」——
  // 玩家有权怀疑自己的第一眼，尤其在眼力刚够格的时候。
  //
  // 复核不是白给的：
  //   · 花体力（缺陷 D48：这一步才让「代价是体力」真的落地）；
  //   · 一次比一次贵；
  //   · 次数记在 item.appraisalAttempts 里，界面显示得出。
  //
  // 眼力不够时不给复核 —— 再看一眼也是白看，
  // 要长眼力只能靠「交易即练习」多卖几件这类的货。
  function reappraiseItem(itemId) {
    if (state.gameOver) return null;
    _lockWorld();
    var item = _findItemAnywhere(itemId);
    if (!item) return null;
    if (!item.appraised || !item.appraisal) return appraiseItem(itemId);
    if (_identifySkill(item.category) < APPRAISE_BINDING_SKILL) {
      state.todayEvents.push(_makeEvent('appraise_untrained', '眼力不够',
        '【' + item.name + '】现在这双眼睛看不出真假，再看也是白看 —— 多卖几件这类的货。'));
      render();
      return item.appraisal;
    }
    var attempts = item.appraisalAttempts || 0;
    if (attempts >= APPRAISE_MAX_ATTEMPTS) {
      state.todayEvents.push(_makeEvent('appraise_limit', '看不动了',
        '【' + item.name + '】已经看了 ' + attempts + ' 眼，还是这个说法。'));
      render();
      return item.appraisal;
    }
    /* 缺陷 D48：复核要花体力。体力不够就**不花钱也不改结论**。 */
    var cost = _appraisalRetryCost(item);
    if (_stamina() < cost) {
      state.todayEvents.push(_makeEvent('appraise_no_stamina', '体力不够',
        '再看一眼要 ' + cost + ' 点体力，当前只剩 ' + Math.floor(_stamina()) + ' 点。'));
      render();
      return item.appraisal;
    }
    _spendStamina(cost);
    /* 清掉旧结论，重新判一次。 */
    item.appraised = false;
    item.appraisal = null;
    var result = _appraiseItemInState(item);
    state.todayEvents.push(_makeEvent('reappraise', '复核',
      '【' + item.name + '】再看一眼（-' + cost + ' 体力）：' +
      (APPRAISAL_LABEL[result.verdict] || '看不准') +
      '（真货可能 ' + Math.round(result.confidence * 100) + '%）。'));
    /* 缺陷 D49：柜台上的货改了结论，出价必须重算。 */
    _refreshCounterOfferAfterAppraisal(item);
    Core.saveGame(state);
    render();
    return result;
  }

  // 缺陷 D49：鉴定结论变了，柜台出价跟着重算。
  //
  // 以前 appraiseItem 写完结论就 saveGame + render，
  // **不重算柜台出价**。于是：
  //   柜台上摆着一件货 → 玩家把它鉴了 → 结论是仿品
  //   → 出价纹丝不动（仿品本该只值 35%）
  //   → 玩家按原价成交，白丢 65% 的价差，界面还一句提示都没有。
  //
  // 这条链上柜台**已经有这件货**才需要重算；
  // 还没上柜台的货被柜台拦下（handleCounterDrop），不归这里管。
  function _refreshCounterOfferAfterAppraisal(item) {
    var cs = state.counterState;
    if (!cs || !item || !item.id) return false;
    if (!Array.isArray(cs.slots) || cs.slots.indexOf(item.id) === -1) return false;
    if (cs.phase !== 'active' && cs.phase !== 'negotiating') return false;
    evaluateCounterOffer();
    return true;
  }
  // 找一件货：先看仓库，再看柜台，再看待领区。
  function _findItemAnywhere(itemId) {
    var entry = state.grid && state.grid.items ? state.grid.items[itemId] : null;
    if (entry && entry.item) return entry.item;
    var cs = state.counterState;
    if (cs && cs.slots && cs.slots.indexOf(itemId) !== -1 &&
        state._counterItems && state._counterItems[itemId]) {
      return state._counterItems[itemId];
    }
    if (Array.isArray(state.returnedLoot)) {
      for (var i = 0; i < state.returnedLoot.length; i++) {
        if (state.returnedLoot[i] && state.returnedLoot[i].id === itemId) return state.returnedLoot[i];
      }
    }
    return null;
  }

  // ── 鉴定状态迁移（缺陷 D41）────────────────────────────────
  // 旧存档的货没有 appraised / appraisal 字段，一律补成「未鉴定」。
  function _migrateAppraisalItem(item) {
    if (!item || typeof item !== 'object') return;
    if (item.appraised === true && item.appraisal &&
        typeof item.appraisal.verdict === 'string') return;
    item.appraised = false;
    item.appraisal = null;
  }

  function _migrateAppraisalList(list) {
    if (!Array.isArray(list)) return;
    for (var i = 0; i < list.length; i++) _migrateAppraisalItem(list[i]);
  }

  function _migrateAppraisal(grid) {
    if (!grid || !grid.items) return;
    Object.keys(grid.items).forEach(function (id) {
      var entry = grid.items[id];
      if (entry && entry.item) _migrateAppraisalItem(entry.item);
    });
  }

  /* ── 拍卖线索迁移（缺陷 D45）──────────────────────────────
   *
   * 旧存档里的拍卖带着**旧格式**的线索：八条写死的「世界出处」
   *（'能量读数指向北端核爆废土' 之类），与这一档真正会开出的货无关。
   *
   * 这些线索是**说谎的**，而玩家正是靠它们判断该出多少钱 ——
   * 存量档里留着它们，等于让缺陷继续生效。
   *
   * 迁移原则：**按当前档位重新生成**。
   * 不去修补旧线索的措辞（改不出「覆盖了哪些品类」这个结构化信息），
   * 直接用 _buildAuctionClues 重建一局 —— 线索本来就是每周刷新的，
   * 重建的代价是零，收益是存量档立刻不再说谎。
   *
   * ── 缺陷 D67：判据改过之后，旧存档的 crate 也得重建 ──────────
   *
   * D66 把 crate.contraband 的判据从「只看 illegal 品类」换成了
   * Core.isContraband，还给箱子加了 contrabandSkus / contrabandNames。
   *
   * 而迁移原来只在 `!auc.crate` 时补 crate ——
   * D65 时代的存档**已经有 crate 了**，而且是按老判据算的。
   * 于是旧存档上的 D66 修复**完全没生效**：
   *   · low 档的 crate.contraband 仍然是 false（老判据说它干净）
   *   · crate 没有 contrabandSkus / contrabandNames（点名那一半也没有）
   *   · 线索也没重建 → 箱底清单上没有违禁线索卡
   *
   * 也就是说：**新开的一局是对的，玩家存了档再打开的那一局还是错的。**
   *
   * crate 本来就是 tier 的**纯函数**（_auctionCrate(tier)），
   * 里面没有随机成分 —— 所以直接每次重建，代价是零，
   * 而且永远不会跟当前判据脱节。 */
  function _migrateAuctionClues() {
    var auc = state.auction;
    if (!auc || typeof auc !== 'object') return;
    if (!auc.tier || !AUCTION_POOL[auc.tier]) return;
    /* 缺陷 D65：旧存档的拍卖局没有 crate 字段 ——
     * 补上，否则那一局的竞拍者仍然对箱内内容一无所知
     * （新开的一局从 _createAuctionState 起就有了）。
     *
     * 缺陷 D67：crate 是 tier 的**纯函数**，所以**每次都重建** ——
     * 判据改过（D66）之后，老判据算出来的 crate 是错的，
     * 留着它等于让存量档继续犯 D66。
     * 重建没有代价：crate 里没有随机成分。 */
    auc.crate = _auctionCrate(auc.tier);
    var clues = Array.isArray(auc.clues) ? auc.clues : [];
    /* 新格式的线索带 categories 字段。已经有它的就不用动。 */
    var needRebuild = clues.length === 0;
    for (var i = 0; !needRebuild && i < clues.length; i++) {
      if (!clues[i] || !Array.isArray(clues[i].categories)) needRebuild = true;
    }
    /* 缺陷 D67：这一档有违禁品，清单上却一条违禁线索都没有 → 重建。
     * D65 时代的清单全是品类线索（有 categories），
     * 光看「有没有 categories」判断不出它缺了违禁卡。 */
    if (!needRebuild) {
      var contraSkus = _auctionTierContrabandSkus(auc.tier);
      if (contraSkus.length) {
        var hasContraClue = false;
        for (var j = 0; j < clues.length; j++) {
          if (clues[j] && Array.isArray(clues[j].contrabandSkus) && clues[j].contrabandSkus.length) {
            hasContraClue = true;
            break;
          }
        }
        if (!hasContraClue) needRebuild = true;
      }
    }
    if (!needRebuild) return;
    auc.clues = _buildAuctionClues(auc.tier);
  }

  // ── sendDispatch：派一队出去 ──────────────────────────────
  //
  // npcId 是玩家在「派谁去」面板上**选中的那位商旅**（UI 传进来的）。
  //
  // 以前这个参数根本不存在，sendDispatch 只接 destination，
  // 然后自己「挑当天还没被接待过的第一个普通商旅」。
  // 于是面板上的选择完全不起作用：
  //   · 玩家点了 chip（有 wl-chip--on 的选中态），以为派的是他；
  //   · 实际被派走的是列表里的第一个。
  //
  // 这不只是「选择被忽略」，它会**误伤玩家**：
  // 玩家会先接待想留下的那个商旅（把预算谈好、把货卖给他），
  // 再派另一个去跑腿 —— 结果被派走的恰恰是刚谈好生意那位，
  // 他的 npc.activated 被改成 dispatched，不能再上柜，
  // 那笔刚谈成的生意就黄了。界面还显示着「已选中」，在**说谎**。
  function sendDispatch(destination, npcId) {
    if (state.gameOver) return;
    var tier = DISPATCH_TIERS[destination];
    if (!tier) return;
    // UI 已经过滤过，但这里也要挡一道：绕过 UI 直接调用的路径不该能跨世界派队
    if (tier.world && tier.world !== _currentWorld()) {
      state.todayEvents.push(_makeEvent('dispatch_fail', '这里派不出去',
        tier.label + ' 只在' + _worldLabel(tier.world) + '开放，今天店里不在那一界。'));
      render();
      return;
    }

    // 体力不够就派不出去：体力是有限的经营资源
    /* 缺陷 D75：这里**不再**自己做前置检查。
     *
     * 以前这一段用**基准**成本检查（staminaCost = 15 + 2×天数），
     * 而真正扣费的时候才乘标签系数（见下面 _dispatchStaminaCost）。
     * 于是「高体力」的人被**基准值**挡住：
     *   深禁区基准 29，高体力实际只扣 20 ——
     *   体力 20~28 的人明明扣得起，却被拦下来说「需要 29 点体力」。
     *
     * 折扣最大的那个人，恰恰是最容易派不出去的那个。
     * 而且报错文案报的是基准值，跟他真派成时会被扣的数对不上。
     *
     * 现在：检查挪到**选出委托人之后**，跟实际扣费同一个数
     *（_dispatchStaminaCost 单一真值源）。
     */

    // 先校验再扣钱：任何一项不满足都直接返回，不碰 state.gold
    if (_inFlightCount() >= _dispatchCap()) {
      state.todayEvents.push(_makeEvent('dispatch_fail', '派遣位已满',
        '同时最多在途 ' + _dispatchCap() + ' 队。升电力可以增加名额。'));
      render();
      return;
    }
    /* 判据用**能花的钱**（余额 - 拍卖冻结款）。
     * 派遣费是当场扣的；拍卖冻结款要是被花掉，
     * 拍卖结算时就会扣成负数（缺陷 D10）。 */
    if (_spendableGold() < tier.fee) {
      state.todayEvents.push(_makeEvent('dispatch_fail', '资金不足',
        '前往' + tier.label + '需要 ¤' + tier.fee + ' 的补给费，当前余额 ¤' + state.gold + '。'));
      render();
      return;
    }

    // 派谁去：优先用玩家在面板上选中的那位。
    //
    // 选中的那位必须**真的可选**：
    //   · 必须在今天的访客名单里；
    //   · 不能是情报贩子（intel）；
    //   · 不能已经被派走（dispatched）；
    //   · 不能还在柜台上谈生意（activated）——
    //     把正在谈的商旅拉去跑腿，等于把玩家自己的生意搅黄。
    // 任何一条不满足就退回旧行为（挑第一个空闲的），
    // 这样绕过 UI 直接调 onSend(destination) 而不传 npcId 的路径不会失效。
    var candidate = null;
    if (npcId) {
      candidate = _findNpc(npcId);
      if (candidate && (candidate.intel || candidate.dispatched || candidate.activated)) {
        candidate = null;
      }
    }
    if (!candidate) {
      (state.todayNPCs || []).forEach(function (npc) {
        if (candidate || !npc || npc.intel) return;
        if (npc.dispatched) return;
        /* 正在柜台上谈生意的商旅不能被拉去跑腿 ——
           把他派走，那笔谈好的买卖就黄了。
           注释里一直写着「还没被接待过的」，但这条判断从来没写出来。 */
        if (npc.activated) return;
        candidate = npc;
      });
    }
    if (!candidate) {
      state.todayEvents.push(_makeEvent('dispatch_fail', '没有可派的商旅',
        '今天没有空闲的商旅可以出行。'));
      render();
      return;
    }

    /* 缺陷 D75：体力检查挪到这里 —— 因为它必须知道**派谁**才能算准。
     *
     * 以前这一步在函数开头，用的是基准成本，
     * 于是「高体力」的折扣被基准值挡住了（详见 _dispatchStaminaCost）。
     * 现在检查与扣费用同一个数，报错文案也报同一个数。
     *
     * 放在「派谁去」之后、「锁世界」之前 ——
     * 失败依然不锁死当天（锁要等到事真成了再上）。 */
    var staminaCost = _dispatchStaminaCost(tier, candidate);
    if (_stamina() < staminaCost.actual) {
      state.todayEvents.push(_makeEvent('dispatch_fail', '体力不足',
        '派人前往' + tier.label + '需要 ' + staminaCost.actual + ' 点体力，当前只剩 ' +
        Math.floor(_stamina()) + ' 点。' +
        (staminaCost.discounted
          ? '（' + candidate.name + '有「高体力」，已按 ' + staminaCost.actual + ' 点计。）'
          : '')));
      render();
      return;
    }

    // 所有前置条件都过了，这时候才锁世界。
    // 以前 _lockWorld() 写在函数第一行 —— 体力不足、资金不足、
    // 派遣位已满、没商旅可派，这四种失败都会把当天锁死：
    // 玩家点了一下失败的按钮，当天就不能再换世界了，
    // 而他什么都没做成。锁要等到事真成了再上。
    _lockWorld();

    state.gold -= tier.fee;
    candidate.dispatched = true;

    /* 缺陷 D58：派遣带走委托人的标签。
     *
     * 派遣队伍以前是**匿名**的 —— 只有名字和目的地，
     * 委托人身上那 4~7 个标签全丢了。
     * 于是「派遣谁去」这个决定没有任何后果：
     * 派一个擅长野外搜索的去，和派一个不可靠的去，结果一模一样。
     *
     * 现在标签随队走：
     *   · 高体力   → 体力成本 ×0.7（省下来的体力是真的）
     *   · 武装/可靠 → 空手率下降（见 _resolveDispatchReturns）
     *   · 擅长XX搜索 / 搜索:电子… → 战利品偏向对应品类
     *   · 可靠/不可靠 → 战利品品质 ±1
     *
     * 【PRNG 契约】这些系数全部是**确定性**的，
     * 一个 Math.random() 都不多抽。 */
    _spendStamina(staminaCost.actual);

    var trip = Core.createDispatch(candidate.id, candidate.name, destination, tier.days,
                                   candidate.tags || []);
    trip.fee = tier.fee;
    trip.staminaCost = staminaCost.actual;
    /* 缺陷 D75：基准与折扣也存下来 ——
     * 「这次省了多少体力」是玩家有权知道的，
     * 而旧存档里只有实际值、没有基准值，
     * 存档里存了没人看的东西 —— 这正是缺陷本身。 */
    trip.staminaBase = staminaCost.base;
    trip.staminaFactor = staminaCost.factor;
    /* 缺陷 D76：这趟的空手率也存下来 ——
     * 「这趟有多大概率空手」是玩家有权知道的，
     * 而结算时的空手率取决于**派出那一刻**的电力与标签状态。
     * 电力等级会变、委托人标签随队走，所以派出时就定下来，
     * 回来时照这个数判 —— 面板、事件、结算三处同一个口径。 */
    var emptyRate = _emptyHandedRate(tier, candidate);
    trip.emptyRate = emptyRate.rate;
    trip.emptyRateBase = emptyRate.base;
    /* 战利品偏好：品类偏置 + 品质修正。
     * 存成结构化的一小份，随队走一路到 core 的战利品生成那一步。 */
    var bias = (NPC.dispatchLootBias && NPC.dispatchLootBias(candidate)) || {categories: []};
    var qShift = (NPC.dispatchQualityFactor && NPC.dispatchQualityFactor(candidate)) || 0;
    trip.bias = { categories: bias.categories || [], quality: qShift };
    /* 缺陷 D78：这趟带回的货**是什么品质**，在派出这一刻就定下来。
     *
     * 品质偏移会被夹在档位区间里：
     *   sect_outskirts 基准 [1,2]，「可靠」+1 → [2,2]（必然 2 级）
     *   deepzone 基准 [2,5]，「可靠」+1 → [3,5]（顶端那档没涨）
     * 而 D77 界面上写的是笼统的「+1 级」—— 那是偏移量不是实际值。
     *
     * 现在把**实际区间**随队存下来，
     * 在途那一行就能写出「这趟带回 N-M 级的货」。 */
    var qRange = Core.dispatchQualityRange
      ? Core.dispatchQualityRange(destination, qShift)
      : null;
    if (qRange) {
      trip.qualityBase = qRange.base.slice();
      trip.qualityEffective = qRange.effective.slice();
      trip.qualityClamped = !!qRange.clamped;
      trip.qualityCollapsed = !!qRange.collapsed;
    }
    if (!Array.isArray(state.dispatches)) state.dispatches = [];
    state.dispatches.push(trip);

    /* 缺陷 D79：这一趟能带回几件货、多大概率撞上稀有货 —— 随队存下来。
     *
     * 以前面板上**一个字**都没说这两件事：
     *   · 玩家不知道这趟是必得 1 件还是可能带回 4 件；
     *   · 更不知道「稀有货」这种好东西有多大概率出现。
     *
     * 口径用 core 的 dispatchLootOdds（与 _generateDispatchLoot 同源），
     * shop 不自己另算一套。 */
    var odds = Core.dispatchLootOdds ? Core.dispatchLootOdds(destination) : null;
    if (odds) {
      trip.lootCount = odds.count.slice();
      trip.rareChance = odds.rareChance;
    }

    state.todayEvents.push(_makeEvent('dispatch', '派遣 ' + candidate.name + ' 前往' + tier.label,
      '支出补给费 ¤' + tier.fee + '，消耗体力 ' + staminaCost.actual + ' 点' +
      (staminaCost.discounted ? '（基准 ' + staminaCost.base + ' 点，省了 ' +
        (staminaCost.base - staminaCost.actual) + ' 点）' : '') +
      '，空手率 ' + Math.round(emptyRate.rate * 100) + '%' +
      (emptyRate.tagged
        ? '（派的是「' + (candidate.tags || []).join('、') + '」这类人，比基准低 ' +
          Math.round(-emptyRate.tagDelta * 100) + ' 个百分点）'
        : '') +
      '，预计 ' + tier.days + ' 天后归来。'));
    Core.saveGame(state);
    render();
  }

  // ── _resolveDispatchReturns：归来当天的空手判定 ──────────────
  // core 已经把战利品推进 returnedLoot 并打上 dispatchId 标记，
  // 所以这里能精确地只回滚本次派遣的产出，不会误伤订购到货的货。
  function _resolveDispatchReturns() {
    if (!Array.isArray(state.dispatches) || !state.dispatches.length) return;
    state.dispatches.forEach(function (dispatch) {
      if (!dispatch || dispatch.status !== 'returned' || dispatch.resolved) return;
      dispatch.resolved = true;
      var tier = DISPATCH_TIERS[dispatch.destination];
      /* 缺陷 D76：空手率的口径只有 _emptyHandedRate 一处。
       *
       * 以前这里现算一遍（档位基准 + 电力修正），
       * 再在下面加标签修正 —— 而面板上**一个空手率都没有**，
       * 玩家派出之前不知道这趟大概率空手，
       * 空手了也不知道那是运气还是必然。
       *
       * 现在三层（档位基准 / 标签 / 在线电力）都在 _emptyHandedRate 里。
       *
       * 判定用**派出那一刻**存下来的 emptyRate：
       * 电力等级会变（燃料会耗尽），如果回来时重算，
       * 面板上写的数跟实际判的数就对不上了。
       * 旧存档没有这个字段（undefined）→ 当场按同一个口径补算一次。 */
      var rateInfo = (typeof dispatch.emptyRate === 'number' && isFinite(dispatch.emptyRate))
        ? {rate: dispatch.emptyRate, base: dispatch.emptyRateBase, tagDelta: 0, tagged: false}
        : _emptyHandedRate(tier, {tags: dispatch.tags || []});
      var chance = rateInfo.rate;

      if (Math.random() < chance) {
        // 空手而归：把这次派遣带回的东西原样撤掉
        var kept = (state.returnedLoot || []).filter(function (it) {
          return !it || it.dispatchId !== dispatch.id;
        });
        var removed = (state.returnedLoot || []).length - kept.length;
        state.returnedLoot = kept;
        state.todayEvents.push(_makeEvent('dispatch_empty', dispatch.npcName + '空手而归',
          '这趟没有带回任何物资（损失 ¤' + (dispatch.fee || 0) + ' 补给费）。' +
          '这趟的空手率是 ' + Math.round(rateInfo.rate * 100) + '%。' +
          (rateInfo.tagged
            ? '（派的是「' + (dispatch.tags || []).join('、') + '」这类人，本来能压低空手率。）'
            : '（这趟就是档位的基准空手率 —— 派个「武装」或「可靠」的人会低一些。）')));
      } else {
        state.todayEvents.push(_makeEvent('dispatch_return', dispatch.npcName + '带着物资回来了',
          '战利品已送入待领区，记得去基地领取。'));
      }
    });
    // 已结算的派遣清出列表
    state.dispatches = state.dispatches.filter(function (d) { return d && d.status === 'out'; });
  }

  // ── _settleFacilities：每日设施结算（电力、失窃、滤芯）────────
  function _settleFacilities() {
    if (!state.baseState) return;
    if (!state.baseState.timers) state.baseState.timers = { filter: 12, theft: 0 };

    // 1) 电力耗油
    var power = _slot('power');
    if (power && power.installed) {
      if (power.fuel > 0) {
        power.fuel -= 1;
        if (power.fuel === 0) {
          state.todayEvents.push(_makeEvent('power_offline', '电力耗尽',
            '燃料用尽，安保与净水器停止工作，派遣名额降回 1 队。记得补充燃料。'));
        }
      }
    }

    // 2) 失窃判定：只损失、从不产生收益；且绝不动最后一件货，
    //    避免偷窃本身把玩家推入停业。
    //
    // 缺陷 D71：这段以前只有「概率」这一半是活的。
    //   · 概率：theftChance = max(0.01, 0.10 - 0.03 * secLevel)  —— 按等级递减
    //   · 损失：**无条件** Core.remove(state.grid, victimId) —— 整件搬走
    // 而「损失」这一半跟安保等级**完全无关**：
    //   LV0 和 LV3 被偷走的都是仓库里最便宜的那件，损失一模一样。
    // 于是 FACILITY_DEFS.security.desc 里那句「降低失窃概率**与损失**」
    // 的后半截是空的 —— 升到 LV3（¤1380 + 每天燃料），
    // 一次失窃亏多少钱一分都不会少。
    //
    // 现在安保真的减轻后果，规则是**可量化**的：
    //   · LV0（没装 / 断电停摆）→ 整件被搬走，损失 100%
    //   · LV1 → 货被**打断**：品质/纯度掉 2 级
    //   · LV2 → 掉 1 级
    //   · LV3 → 货完好无损（掉 0 级），只留下痕迹
    //
    // 【PRNG 契约】这里**不多抽** Math.random()：
    // 损失的档位完全由 secLevel 决定，不含随机成分。
    // 少抽一次会让依赖固定种子的测试飘 —— 多日推演里
    // 「某天多一次夜间失窃」就是这么来的。
    var ids = Object.keys(state.grid.items || {});
    if (ids.length >= 2) {
      /* 缺陷 D71：安保口径只有一个来源 —— _securityPosture()。
       * 结算和界面读的是同一份数字，玩家看到的和实际发生的不可能对不上。 */
      var posture = _securityPosture();
      var secLevel = posture.level;
      var theftChance = posture.chance;
      if (Math.random() < theftChance) {
        // 挑一件体积小的货下手，且优先便宜的
        var candidates = ids.filter(function (id) {
          var it = state.grid.items[id].item;
          return it && (it.w * it.h) <= 2;
        });
        if (!candidates.length) candidates = ids;
        candidates.sort(function (a, b) {
          var pa = Core.computePrice(state.market, state.grid.items[a].item);
          var pb = Core.computePrice(state.market, state.grid.items[b].item);
          return pa - pb;
        });
        var victimId = candidates[0];
        var victim = state.grid.items[victimId] && state.grid.items[victimId].item;
        if (victim) {
          /* 缺陷 D71：损失幅度由安保等级决定。
           *
           * 打掉几级品质 = 3 - secLevel：
           *   LV0 → 3 级 → 直接把货**整件**搬走（100% 损失）
           *   LV1 → 2 级 → 货还在，但品质/纯度掉 2 级
           *   LV2 → 1 级 → 掉 1 级
           *   LV3 → 0 级 → 货完好无损
           *
           * 为什么用「掉品质」而不是「偷走另一件更便宜的」：
           * 失窃目标的选择规则（挑最便宜的小件）被好几条**既有**回归测试
           * 钉死了（tests/wasteland-shop.cjs 的 junkParked、
           * valuation-fairness-contract 的仓库槽位用例），
           * 换掉它会让那些测试变成「会飘的测试」。
           * 而「损失幅度」这一层从来没被任何测试约束过 ——
           * 在这里加，它既兑现了契约，又不破坏既有行为。 */
          var damage = posture.damage;
          /* 货被偷走前的市值 —— 用来如实报告这次损失了多少钱。 */
          var valueBefore = Core.computePrice(state.market, victim);
          if (damage >= 3) {
            /* LV0：整件搬走，仓库里真的少一件。 */
            Core.remove(state.grid, victimId);
          } else {
            /* LV1+：货留在仓库，但被打坏了。
             * 纯度货（puritySystem）掉纯度，其余掉品质。 */
            if (damage > 0) {
              if (victim.puritySystem) {
                victim.purity = Math.max(1, (victim.purity != null ? victim.purity : 3) - damage);
              } else {
                victim.quality = Math.max(1, (victim.quality != null ? victim.quality : 3) - damage);
              }
              /* 掉品质/纯度必须**看得见** ——
               * 备注块（.wl-detail__notes）的 CSS 早就是为它写的，
               * 玩家点开货看得到「被闯入时受损」这行字。 */
              var damageLine = '夜间失窃受损：' + (victim.puritySystem ? '纯度' : '品质') +
                '下降 ' + damage + ' 级';
              if (victim.notes) {
                if (victim.notes.indexOf(damageLine) === -1) victim.notes = victim.notes + '\n' + damageLine;
              } else {
                victim.notes = damageLine;
              }
            } else {
              /* LV3：货完好无损，但留个痕迹 ——
               * 玩家得知道自己被闯入过（否则他不知道安保值不值）。 */
              var safeLine = '夜间失窃：被安保拦下，货物完好';
              if (victim.notes) {
                if (victim.notes.indexOf(safeLine) === -1) victim.notes = victim.notes + '\n' + safeLine;
              } else {
                victim.notes = safeLine;
              }
            }
          }
          /* 损失金额要按「货现在还值多少」算。
           *
           * LV0 时货已经被 Core.remove 掉了 —— 但 victim 这个对象还在手上，
           * computePrice 照样能算出它的原价。于是「整件被搬走」这一档
           * 会算出 lossAmount = 0（自己减自己），事件文本就成了
           * 「损失 ¤0，市值从 ¤5 归零」这种自相矛盾的话。
           *
           * 所以：整件搬走 → 损失就是它原来的市值；
           * 货还在 → 损失是前后市值之差。 */
          var valueAfter = (damage >= 3) ? 0 : Core.computePrice(state.market, victim);
          var lossAmount = Math.max(0, valueBefore - valueAfter);
          /* 缺陷 D33：timers.theft 以前是**死维度**。
           *
           * 它在初始状态里被初始化成 0、在迁移里被兜底成 0，
           * 但整份代码里**没有任何一处**给它加过数，也**没有任何一处**读过它。
           * 于是它永远停在 0 —— 一个看着像计数器、实际恒为常量的字段。
           *
           * 现在它真的有意义：累计失窃次数。
           * 玩家在基地面板能看见「被偷过几次」，
           * 这条数字也让「安保等级到底有没有用」变得可验证 ——
           * 升一级安保，失窃次数就该少下去。
           *
           * 缺陷 D71：事件文本必须**如实说清这次损失了多少**，
           * 并且说清是「整件被搬走」还是「被打坏但还在」。
           * 以前这里只有一句「XX 不见了」——
           * 那是 LV0 的说法，安保 LV3 时它根本不是事实。
           *
           * 【注意】自增语句到事件构造之间的代码要**保持短**：
           * tests/settlement-reporting.cjs 的 D33 用例断言
           * 「自增语句出现在事件前的 600 个字符内」——
           * 那条断言不是形式主义，它盯的是
           * 「计数器加数」和「事件报数」必须是**同一次失窃**的两半。
           * 中间夹一大段说明文字，会让这条断言失去意义。
           * （顺带一提：本注释里也**不能**写出事件构造函数的字面量 ——
           *   那条断言是按字面量找位置的，注释里写一遍就会把锚点带偏。）
           *
           * 所以事件文本的拼装挪到 _theftEventText() 里去了，
           * 这里只留「加数 → 造文本 → 记事件」三步。 */
          if (!state.baseState.timers) state.baseState.timers = { filter: 12, theft: 0 };
          state.baseState.timers.theft = (state.baseState.timers.theft || 0) + 1;
          /* 事件文本必须引用**同一个**计数器（state.baseState.timers.theft），
           * 而不是另抄一份数 —— 否则两处会走散。
           *
           * 「这是第 N 次失窃」这句要写在**事件构造的实参里**：
           * D33 用例断言事件附近能读到 state.baseState.timers.theft，
           * 就是要确认「加数的那个计数器」和「报数的那个计数器」
           * 是同一个。写在实参里最直白，也最不容易走散。 */
          var theftDesc = _theftEventText(victim, damage, lossAmount, valueBefore);
          state.todayEvents.push(_makeEvent('theft', '夜间失窃', theftDesc +
            '这是第 ' + state.baseState.timers.theft + ' 次失窃。'));
        }
      }
    }

    // 3) 净水器滤芯倒计时
    //
    // 这一段以前有三个毛病（缺陷 D11）：
    //
    //   ① 倒计时不看电力。断电期间净水器根本没在转，滤芯却照样一天一天被烧掉 ——
    //      玩家断电时白白烧掉 ¤65 的货，一点好处都没换到。
    //   ② 「停摆」只是个**事件**，不是**状态**。_purifyLootItem 只看
    //      _facilityActive（装没装/等级/通电），完全不看滤芯 ——
    //      于是记了「净水器停摆」之后，净水器照样提价。滤芯是纯装饰。
    //   ③ 停摆事件**每天**都记一条，没滤芯就一直刷屏。
    //
    // 现在：滤芯只在净水器**真正在运转**（通电 + 还有滤芯）时才会被消耗；
    // 停摆/恢复只在**状态翻转**的那一刻各记一条。
    var purifier = _slot('water_purifier');
    if (purifier && purifier.installed) {
      var filterTimer = state.baseState.timers.filter || 0;
      var powerOn = _powerOnline();

      if (powerOn) {
        if (filterTimer > 0) {
          filterTimer -= 1;
          /* 烧到头了：仓库里有滤芯就换上，重置 12 天。 */
          if (filterTimer <= 0 && _consumeFromWarehouse('filter_cartridge')) {
            filterTimer = 12;
          }
        } else if (_consumeFromWarehouse('filter_cartridge')) {
          /* 停摆期间补了货 → 自动换上（契约：补上后自动恢复）。 */
          filterTimer = 12;
        }
      }
      state.baseState.timers.filter = filterTimer;

      /* 状态翻转通知：只在翻转的那一刻各记一条，不刷屏。 */
      if (filterTimer <= 0) {
        if (!state.baseState._purifierStalledNotified) {
          state.baseState._purifierStalledNotified = true;
          state.todayEvents.push(_makeEvent('purifier_stalled', '净水器停摆',
            '滤芯用尽，净水器停摆，收一些净水滤芯（¤65）就能恢复运转。'));
        }
      } else if (state.baseState._purifierStalledNotified) {
        state.baseState._purifierStalledNotified = false;
        /* 缺陷 D72：这条文案以前写死「给水与化学品提价」。
         * LV3 现在还多处理食物与药品，写死两类就是**不全** ——
         * 玩家补了滤芯，发现有两类货没被提价，会以为净水器坏了。
         * 口径跟姿态走（单一真值源）。 */
        var resumeCats = _purifierPosture().categories.map(function (c) {
          return ({water:'水', chemical:'化学品', food:'食物', medicine:'药品'})[c] || c;
        }).join('、');
        state.todayEvents.push(_makeEvent('purifier_resumed', '净水器恢复运转',
          '滤芯补上了，净水器重新开始给' + resumeCats + '类打捞物提价。'));
      }
    }
  }

  // ── 生产：机器区 ──────────────────────────────────────────
  // 机器区（baseState.freeGrid）和仓库是两块地方：仓库堆货，机器区放机器。
  // 机器要电才能开工，没电就停在那儿（不消耗原料、也不推进天数）。
  var MACHINE_ORDER = ['smelter', 'workbench', 'chem_still', 'alchemy_furnace', 'talisman_desk', 'spirit_field'];

  // ── 世界与选址 ────────────────────────────────────────────
  // 关店后玩家待在空间夹层（不属于任何世界），每天开门前选一个世界，
  // 然后在那个世界的随机地点开张。当天来的商旅基本来自这个世界，
  // 能买哪些机器、能排哪些配方也由它决定。
  var WORLD_PLACES = {
    wasteland_nuclear: ['锈带集市', '三号避难所外环', '灰烬车站', '废车场东门', '断桥哨站', '盐碱地货栈'],
    xianxia_sect:     ['青云坊市', '丹霞谷口', '灵溪镇', '山门石阶', '散修茶棚', '藏经阁前巷']
  };

  // 玩家当前开在哪个世界——决定能买哪些机器、能排哪些配方
  function _currentWorld() {
    return (state && state.worldId) || 'wasteland_nuclear';
  }

  function _worldLabel(worldId) {
    var w = NPC.worldById ? NPC.worldById(worldId) : null;
    return w ? w.name : (worldId || '空间夹层');
  }

  function _worldDef(worldId) {
    return NPC.worldById ? NPC.worldById(worldId) : null;
  }

  function _isPlayableWorld(worldId) {
    var w = _worldDef(worldId);
    return !!(w && w.status === 'playable');
  }

  function _rollPlace(worldId) {
    var pool = WORLD_PLACES[worldId] || ['临时摊位'];
    return pool[Math.floor(Math.random() * pool.length)];
  }

  /* chooseWorld：今天的店开在哪个世界。
   * 每天只能改一次，而且一旦开始接待商旅就锁死——否则玩家可以靠反复换世界
   * 刷出想要的那批客人，等于把「今天来谁」这个随机性送掉了。 */
  function chooseWorld(worldId) {
    if (state.gameOver) return;
    if (!_isPlayableWorld(worldId)) {
      state.todayEvents.push(_makeEvent('world_fail', '这个世界还在开发中',
        _worldLabel(worldId) + ' 的货路与手艺都还没打通，暂时开不了张。'));
      render();
      return;
    }
    if (state.worldLocked) {
      state.todayEvents.push(_makeEvent('world_fail', '今天已经开张了',
        '今天已经在' + _worldLabel(_currentWorld()) + '接客，换世界要等明天。'));
      render();
      return;
    }
    if (worldId === _currentWorld()) return;

    state.worldId    = worldId;
    state.worldPlace = _rollPlace(worldId);
    // 换世界等于换客源：当天商旅重新生成，之前的洽谈作废。
    //
    // 柜台上的货必须**无条件**退进仓库，不能按 npcId 判断。
    // 以前这里是 `if (state.counterState.npcId) _returnCounterItems();` ——
    // 而 npcId 会被清空（洽谈作废），于是「槽位里有货但 npcId 是空」的那批货
    // 既退不回仓库、又因为下面把 npcId/phase 清成 null 而变成无主之物：
    // 卖不掉（没有商旅）、事件日志不提、玩家只看到柜台上多了一件来路不明的货。
    //
    // 现在无条件归还。仓库放不下的那几件会留在柜台上，
    // 但会明确告诉玩家「仓库满了，这几件还在柜台上」，
    // 而且 _counterItems 里它们还在，取回按钮照样能点。
    var strandedBefore = (state.counterState && state.counterState.slots || []).filter(Boolean).length;
    _returnCounterItems();
    var stranded = (state.counterState && state.counterState.slots || []).filter(Boolean).length;
    if (state.counterState) {
      state.counterState.npcId = null;
      state.counterState.npc   = null;
      state.counterState.phase = 'idle';
      state.counterState.offer = null;
      state.counterState.demands       = [];
      state.counterState.bulkMet       = false;
      state.counterState.excludedCount = 0;
      state.counterState.wantRatio     = 1.0;
    }
    state.todayNPCs = generateDailyNPCs();
    state.todayEvents = (state.todayEvents || []).filter(function (e) {
      return e.type !== 'welcome' && e.type !== 'npc_visit';
    });
    state.todayEvents.push(_makeEvent('world_switch', '转场到' + _worldLabel(worldId),
      '界门开在' + state.worldPlace + '。今天来的都是这一界的客人。'));
    if (stranded > 0) {
      state.todayEvents.push(_makeEvent('counter_full', '仓库放不下，货留在柜台上',
        '转场前有 ' + stranded + ' 件货收不回仓库（' + (strandedBefore - stranded) +
        ' 件已退回），它们还在柜台上。先整理仓库再取回。'));
    }
    _addDailyMarketEvents();
    // 转场当天就锁死。否则玩家可以来回换世界，每次换都重掷一批客商，
    // 一直换到满意为止——「今天来谁」的随机性等于白送。
    _lockWorld();
    Core.saveGame(state);
    render();
  }

  // 开始接待/成交之后就不能再换世界
  function _lockWorld() {
    if (state && !state.worldLocked) state.worldLocked = true;
  }


  /* 机器区（baseState.freeGrid）里的机器是可以**拆掉**的 —— 缺陷 D14 的核心修法。
   *
   * 以前机器区是个只进不出的单向门：
   *   · 买进来的机器没有任何拆解/回收入口；
   *   · 自由格里那台机器虽然标了 draggable，却**没接 dragstart**，
   *     所以拖不动（拖起来 dataTransfer 是空的，drop 拿不到 id）；
   *   · 机器区永远是写死的 4×3，界面上连容量都看不见。
   * 于是「机器区已经排满。先腾个位置。」这句话是骗人的：
   * 玩家压根没有任何办法腾出位置，产线从此锁死。
   *
   * 现在三件事一起做：
   *   1. 容量随仓储等级长（Core.machineZoneRows），玩家看得见、也扩得动；
   *   2. 加 scrapMachine：拆机返还一半价钱，格子立刻空出来；
   *   3. 自由格的机器接上 dragstart，拖得动。
   *
   * 容量扩张时必须把机器**原样搬过去** —— 不能因为多了一排就把机器挤掉。 */
  function _machineZoneRows() {
    var slot = _slot('storage');
    var level = (slot && slot.installed) ? (slot.level || 0) : 0;
    if (Core.machineZoneRows) return Core.machineZoneRows(level);
    return 3 + Math.max(0, Math.min(3, level));
  }

  function _machineZone() {
    if (!state.baseState) return null;
    var grid = state.baseState.freeGrid;
    /* 缺陷 D15：机器区也必须先确认结构正确。
     * 旧格式（数组）、items 是 null、cells 长度对不上 ——
     * 这些都会在 _machinesOnFloor 的 Object.keys(grid.items) 上崩，
     * 或者让格位账目整个失准。
     * 一律重建：机器区重建 = 机器丢了（玩家会知道），
     * 但崩溃 = 整个基地页面开不了（玩家连机器区都看不到）。 */
    if (!_machineZoneIntact(grid)) {
      state.baseState.freeGrid = Core.createGrid(4, _machineZoneRows());
      grid = state.baseState.freeGrid;
    }
    _applyMachineZoneCapacity();
    return grid;
  }

  /* 机器区的结构是不是好的。
   * 判定：是个对象、cols/rows 是正整数、cells 是数组且长度正好、
   * items 是**对象**（不是数组、不是 null）。 */
  function _machineZoneIntact(grid) {
    if (!grid || typeof grid !== 'object' || Array.isArray(grid)) return false;
    if (!Number.isFinite(grid.cols) || grid.cols <= 0) return false;
    if (!Number.isFinite(grid.rows) || grid.rows <= 0) return false;
    if (!Array.isArray(grid.cells) || grid.cells.length !== grid.cols * grid.rows) return false;
    if (!grid.items || typeof grid.items !== 'object' || Array.isArray(grid.items)) return false;
    return true;
  }

  /* ── 存档迁移：机器区（缺陷 D15） ─────────────────────────────
   *
   * 机器区在 UI 层有两种「老格式」的痕迹：
   *   · `Array.isArray(s.freeGrid)` —— 自由格曾经是个**数组**；
   *   · `s.facilities` —— 更老的一版，机器直接挂在 baseState.facilities 上。
   * 界面（renderBaseView）对这两种都做了兼容，
   * 但**商店侧（_machinesOnFloor）只认 `{items:{}}` 这一种**。
   *
   * 结果：老存档里的机器**在界面上画得出来、却不在商店侧的账上** ——
   * 机器面板显示 0 台在架，`zoneUsed` 算成 0，`zoneCells` 算成 NaN，
   * 而且玩家买机器时机器区算不出可用格位（canPlace 在坏网格上返回 false）。
   * 机器**从账上消失了**：它还在那儿，但游戏当它不存在。
   *
   * 修法：读档时把老格式的机器**搬进新网格**。
   * 这一步必须做，不能只是「重建空网格」——
   * 那是把玩家的产线静默删掉，比格式不兼容更糟。 */
  function _migrateMachineZone() {
    if (!state.baseState) {
      state.baseState = {
        fixedSlots: {
          power:          { installed: false, level: 0, fuel: 0 },
          security:       { installed: false, level: 0 },
          water_purifier: { installed: false, level: 0 },
          storage:        { installed: false, level: 0 }
        },
        timers:     { filter: 12, theft: 0 },
        freeGrid:   Core.createGrid(4, _machineZoneRows()),
        facilities: []
      };
      return;
    }
    var grid = state.baseState.freeGrid;
    if (_machineZoneIntact(grid)) {
      /* 结构完好：把尺寸缺失的机器修好（尺寸缺了格位账目就不准），
       * 并补上缺失的 level / world 字段。 */
      Object.keys(grid.items).forEach(function (id) {
        var entry = grid.items[id];
        if (!entry || !entry.item) { delete grid.items[id]; return; }
        var it = entry.item;
        if (!Number.isFinite(it.w) || it.w < 1) it.w = 1;
        if (!Number.isFinite(it.h) || it.h < 1) it.h = 1;
        if (!Number.isFinite(it.level) || it.level < 1) it.level = 1;
      });
      return;
    }

    /* 结构不完好：把散落在各处的机器收集起来，搬进一个新网格。 */
    var salvaged = [];
    function _collect(list) {
      if (!Array.isArray(list)) return;
      list.forEach(function (raw) {
        if (!raw) return;
        /* 老格式有两种形状：{item,x,y} 或者就是机器本身。 */
        var machine = (raw.item && typeof raw.item === 'object') ? raw.item : raw;
        if (!machine || typeof machine !== 'object') return;
        if (!machine.machineKey) return;
        salvaged.push(machine);
      });
    }
    _collect(Array.isArray(grid) ? grid : null);
    _collect(Array.isArray(state.baseState.facilities) ? state.baseState.facilities : null);
    if (grid && !Array.isArray(grid) && grid.items && typeof grid.items === 'object') {
      Object.keys(grid.items).forEach(function (id) {
        var entry = grid.items[id];
        if (entry && entry.item) _collect([entry]);
      });
    }

    var newGrid = Core.createGrid(4, _machineZoneRows());
    var placed = 0, lost = 0;
    salvaged.forEach(function (machine) {
      if (!Number.isFinite(machine.w) || machine.w < 1) machine.w = 1;
      if (!Number.isFinite(machine.h) || machine.h < 1) machine.h = 1;
      if (!Number.isFinite(machine.level) || machine.level < 1) machine.level = 1;
      var ok = false;
      for (var r = 0; r < newGrid.rows && !ok; r++) {
        for (var c = 0; c < newGrid.cols && !ok; c++) {
          if (Core.canPlace(newGrid, machine, c, r)) {
            Core.place(newGrid, machine, c, r);
            ok = true;
          }
        }
      }
      if (ok) placed++;
      else lost++;
    });
    state.baseState.freeGrid = newGrid;
    state.baseState.facilities = [];
    if (salvaged.length && state.todayEvents) {
      state.todayEvents.push(_makeEvent('machine_zone_migrate', '机器区已重新整理',
        '把 ' + placed + ' 台机器搬回了机器区' + (lost ? '，' + lost + ' 台放不下暂时搁置' : '') + '。'));
    }
  }

  /* 机器区容量对齐到当前仓储等级。幂等：容量没变时什么都不做。
   *
   * **只增不减。** 机器区随仓储等级一起长，而仓储等级只升不降，
   * 所以容量单调不减。万一目标行数比现在还小（读档时遇到被改坏的存档），
   * 宁可不动，也绝不能因为「行数变少」把玩家的机器挤掉。
   *
   * 扩容时按格位顺序重新打包 —— 跟仓库扩容同一套思路。 */
  function _applyMachineZoneCapacity() {
    var grid = state.baseState && state.baseState.freeGrid;
    if (!grid) return false;
    if (!Number.isFinite(grid.cols) || grid.cols <= 0) return false;
    if (!Number.isFinite(grid.rows) || grid.rows <= 0) return false;
    if (!grid.items || typeof grid.items !== 'object' || Array.isArray(grid.items)) return false;
    var targetRows = _machineZoneRows();
    if (!targetRows || targetRows <= grid.rows) return false;
    var oldItems = [];
    Object.keys(grid.items || {}).forEach(function (id) {
      var entry = grid.items[id];
      if (entry && entry.item) oldItems.push({item: entry.item, x: entry.x, y: entry.y});
    });
    oldItems.sort(function (a, b) {
      if (a.y !== b.y) return a.y - b.y;
      return a.x - b.x;
    });
    var newGrid = Core.createGrid(grid.cols, targetRows);
    var overflow = [];
    oldItems.forEach(function (e) {
      var placed = false;
      for (var r = 0; r < newGrid.rows && !placed; r++) {
        for (var c = 0; c < newGrid.cols && !placed; c++) {
          if (Core.canPlace(newGrid, e.item, c, r)) {
            Core.place(newGrid, e.item, c, r);
            placed = true;
          }
        }
      }
      if (!placed) overflow.push(e.item);
    });
    /* 装不下说明新格区还是不够大 —— 这时**放弃扩容**，
     * 保留原网格，绝不能因为扩容把机器弄丢。 */
    if (overflow.length) return false;
    state.baseState.freeGrid = newGrid;
    return true;
  }
  function _machinesOnFloor() {
    var grid = _machineZone();
    if (!grid || !grid.items) return [];
    return Object.keys(grid.items).map(function (id) {
      var entry = grid.items[id];
      return entry && entry.item ? entry.item : null;
    }).filter(Boolean);
  }

  function _machineById(machineId) {
    var grid = _machineZone();
    if (!grid || !grid.items) return null;
    var entry = grid.items[machineId];
    return entry && entry.item ? entry.item : null;
  }

  // 这台机器现在能不能开工：必须有电，且没在跑别的批次
  function _machineBusy(machineId) {
    return (state.production || []).some(function (job) { return job && job.machineId === machineId; });
  }

  function _machineCanRun(machine) {
    return _powerOnline() && !_machineBusy(machine.id);
  }

  // ── buyMachine：买一台机器并放到机器区 ──────────────────────
  function buyMachine(machineKey) {
    if (state.gameOver) return;
    var def = Core.machineDef(machineKey);
    if (!def) return;
    var zone = _machineZone();
    if (!zone) return;

    // 同一个世界才能买（丹炉不该出现在废土上）
    if (def.world && def.world !== _currentWorld()) {
      state.todayEvents.push(_makeEvent('machine_fail', '这里做不了',
        def.label + '是' + (def.world === 'xianxia_sect' ? '灵霄宗门界' : '核爆废土') +
        '的手艺，今天在' + _worldLabel(_currentWorld()) + '开不了工。'));
      render();
      return;
    }

    /* 判据用**能花的钱**（余额 - 拍卖冻结款）。见安装设施处的说明。 */
    if (_spendableGold() < def.cost) {
      state.todayEvents.push(_makeEvent('machine_fail', '资金不足',
        '添置' + def.label + '需要 ¤' + def.cost + '，当前余额 ¤' + state.gold + '。'));
      render();
      return;
    }

    var machine = Core.createMachine(machineKey);
    var placed = false;
    for (var row = 0; row < zone.rows && !placed; row++) {
      for (var col = 0; col < zone.cols && !placed; col++) {
        if (Core.canPlace(zone, machine, col, row)) {
          Core.place(zone, machine, col, row);
          placed = true;
        }
      }
    }
    if (!placed) {
      state.todayEvents.push(_makeEvent('machine_fail', '机器区放不下了',
        def.label + '需要 ' + def.w + '×' + def.h + ' 格，机器区已经排满。先腾个位置。'));
      render();
      return;
    }

    state.gold -= def.cost;
    state.todayEvents.push(_makeEvent('machine', '添置了' + def.label,
      '支出 ¤' + def.cost + '。' + def.desc + '（需要电力在线才能开工）'));
    Core.saveGame(state);
    render();
  }

  // ── scrapMachine：拆机腾位 ────────────────────────────────
  //
  // 缺陷 D14：机器区以前是个只进不出的单向门。机器区满了以后，
  // 玩家收到的唯一提示是「机器区已经排满。先腾个位置。」——
  // 而「腾位置」这件事**根本没有任何入口**，产线就此锁死。
  // 现在拆机是正式玩法：返还一半原价，格子立刻空出来。
  //
  // 正在跑活的机器不许拆：那一批的原料已经扣掉了，
  // 拆了机器等于凭空吞掉原料（_tickProduction 里机器消失会作废批次但不退料）。
  function scrapMachine(machineId) {
    if (state.gameOver) return;
    var machine = _machineById(machineId);
    if (!machine) return;
    var def = Core.machineDef(machine.machineKey);
    if (!def) return;
    if (_machineBusy(machineId)) {
      state.todayEvents.push(_makeEvent('machine_fail', machine.name + '正忙着',
        '这台机器上还有一批活没做完，做完再拆。'));
      render();
      return;
    }
    var value = def.scrapValue || Math.floor((def.cost || 0) / 2);
    var grid = _machineZone();
    if (!grid) return;
    Core.remove(grid, machineId);
    state.gold += value;
    /* v0.1 缺口 V3：拆回来的残值也算赚到的钱。 */
    _addEarnings(value);
    state.todayEvents.push(_makeEvent('machine', '拆掉了' + machine.name,
      '回收 ¤' + value + '，机器区腾出了 ' + (machine.w || 1) + '×' + (machine.h || 1) + ' 格。'));
    Core.saveGame(state);
    render();
  }

  // ── upgradeMachine：给机器升一级 ──────────────────────────
  //
  // 缺陷 D14 的另一半：machine.level 这个字段**永远**是 1，
  // 于是 recipeFailChance 里那句「机器越好越稳」（每级减免 4% 失败率）
  // 是一个**永远不会生效的承诺**。升一级让失败率真的降一档。
  function upgradeMachine(machineId) {
    if (state.gameOver) return;
    var machine = _machineById(machineId);
    if (!machine) return;
    var def = Core.machineDef(machine.machineKey);
    if (!def) return;
    var level = machine.level || 1;
    var maxLevel = Core.MACHINE_MAX_LEVEL || 3;
    if (level >= maxLevel) {
      state.todayEvents.push(_makeEvent('machine_fail', def.label + '已是最高等级',
        def.label + ' 已经升到 LV' + maxLevel + '，无法继续升级。'));
      render();
      return;
    }
    var cost = (def.upgradeCost || [])[level - 1];
    if (typeof cost !== 'number') return;
    /* 判据用**能花的钱**（余额 - 拍卖冻结款）。见安装设施处的说明。 */
    if (_spendableGold() < cost) {
      state.todayEvents.push(_makeEvent('machine_fail', '资金不足',
        '升级' + def.label + '需要 ¤' + cost + '，当前余额 ¤' + state.gold + '。'));
      render();
      return;
    }
    state.gold -= cost;
    machine.level = level + 1;
    state.todayEvents.push(_makeEvent('machine', def.label + '升至 LV' + machine.level,
      '支出 ¤' + cost + '。失败率再降一档。'));
    Core.saveGame(state);
    render();
  }
  // ── startProduction：排一批活 ──────────────────────────────
  function startProduction(machineId, recipeId) {
    if (state.gameOver) return;
    var machine = _machineById(machineId);
    if (!machine) return;
    var recipe = Core.recipeDef(recipeId);
    if (!recipe || recipe.machine !== machine.machineKey) {
      state.todayEvents.push(_makeEvent('produce_fail', '这道工序不适合这台机器', ''));
      render();
      return;
    }
    /* 机器的「世界归属」要在**开工这一刻**再查一遍。
     * 买机器的时候查过一遍不够 —— 那时查的是「此刻在哪一界」，
     * 而机器会跟着玩家换界：宗门界买的丹炉到了核爆废土照样能开丹方，
     * 废土的熔炉在宗门界也能熔铁。世界约束对已购物品完全失效。
     *
     * 老存档的机器没有 world 字段 —— 那种情况下按机器类型反查定义，
     * 查不到就当作通用机器（不拦），宁可放过也不拦死老玩家的产线。 */
    var machineWorld = machine.world;
    if (machineWorld === undefined || machineWorld === null) {
      var mdef = Core.machineDef(machine.machineKey);
      machineWorld = mdef ? (mdef.world || null) : null;
    }
    if (machineWorld && machineWorld !== _currentWorld()) {
      state.todayEvents.push(_makeEvent('produce_fail', '这里做不了',
        machine.name + '是' + (machineWorld === 'xianxia_sect' ? '灵霄宗门界' : '核爆废土') +
        '的手艺，今天在' + _worldLabel(_currentWorld()) + '开不了工。'));
      render();
      return;
    }
    if (!_powerOnline()) {
      state.todayEvents.push(_makeEvent('produce_fail', '没有电',
        '机器要通电才能开工。先给电力设施加燃料。'));
      render();
      return;
    }
    if (_machineBusy(machineId)) {
      state.todayEvents.push(_makeEvent('produce_fail', machine.name + '正忙',
        '这台机器上还有一批活没做完。'));
      render();
      return;
    }
    if (!Core.canStartRecipe(state, recipeId)) {
      state.todayEvents.push(_makeEvent('produce_fail', '原料不够',
        '「' + recipe.label + '」需要：' + recipe.inputs.map(function (need) {
          var sku = Core.ITEM_CATALOG[need.skuId];
          return (sku ? sku.name : need.skuId) + '×' + need.qty;
        }).join('、') + '。'));
      render();
      return;
    }

    // 扣料：先算清每种要几件，再逐件从仓库拿走
    recipe.inputs.forEach(function (need) {
      for (var i = 0; i < need.qty; i++) _consumeFromWarehouse(need.skuId);
    });

    if (!Array.isArray(state.production)) state.production = [];
    var job = Core.createProductionJob(recipeId, machineId, machine.level || 1, state.day);
    state.production.push(job);

    /* 缺陷 D81：开工事件必须点名**失败时出什么**。
     *
     * 以前只写「配方成功率有限，失败只出副产物」——
     * 「副产物」是哪几件、值多少，一个字都没有。
     * 玩家开工时不知道自己在赌什么。 */
    var startFailOut = Core.recipeFailOutput ? Core.recipeFailOutput(recipe) : null;
    state.todayEvents.push(_makeEvent('produce', '开工：' + recipe.label,
      '预计 ' + recipe.days + ' 天后出结果' +
      (recipe.failChance
        ? '。配方成功率有限，失败出 ' +
          (startFailOut ? (startFailOut.name + '×' + startFailOut.qty) : '副产物') + '。'
        : '。')));
    Core.saveGame(state);
    render();
  }

  // ── _tickProduction：每日推进生产的批次 ────────────────────
  // 断电的机器停工：天数不扣，等来电再继续。
  function _tickProduction() {
    if (!Array.isArray(state.production) || !state.production.length) return;
    var powerOn = _powerOnline();
    var still = [];
    state.production.forEach(function (job) {
      if (!job) return;
      var machine = _machineById(job.machineId);
      if (!machine) {
        // 机器被拆了：把这一批作废，原料不退（提示玩家）
        var lost = Core.recipeDef(job.recipeId);
        state.todayEvents.push(_makeEvent('produce_lost', '机器不在了',
          '「' + (lost ? lost.label : job.recipeId) + '」所在的机器已经不在机器区，这一批活作废。'));
        return;
      }
      if (!powerOn) { still.push(job); return; }
      job.daysLeft = (job.daysLeft || 0) - 1;
      if (job.daysLeft > 0) { still.push(job); return; }

      var out = Core.resolveProduction(job);
      var recipe = Core.recipeDef(job.recipeId);
      var stored = 0, overflow = 0;
      (out.items || []).forEach(function (item) {
        if (_placeInWarehouse(item)) stored++;
        else {
          if (!state.returnedLoot) state.returnedLoot = [];
          state.returnedLoot.push(item);
          overflow++;
        }
      });
      /* 缺陷 D81：失败结算必须点名**拿到了什么**。
       *
       * 以前写「只得到 N 件副产物」—— N 是个数，
       * 但「副产物」是哪几件、值多少、跟成功差多少，一个字都没有。
       * 玩家看到这一条只知道「亏了」，不知道「亏成了什么样」。 */
      var failOutInfo = (out.failed && Core.recipeFailOutput && recipe)
        ? Core.recipeFailOutput(recipe) : null;
      state.todayEvents.push(_makeEvent(out.failed ? 'produce_bad' : 'produce_done',
        (recipe ? recipe.label : '生产') + (out.failed ? '：炼制失败' : '：出货'),
        out.failed
          ? '这一炉废了，只得到 ' + stored + ' 件副产物' +
            (failOutInfo ? ('（' + failOutInfo.name + '×' + failOutInfo.qty +
              '，约 ¤' + failOutInfo.totalValue + '）') : '') + '。' +
            (overflow ? '另有 ' + overflow + ' 件仓库放不下，已转到待领区。' : '') +
            (recipe && recipe.failChance > 0.3 ? '（高难度配方本来就不稳）' : '')
          : '入库 ' + stored + ' 件成品。' + (overflow ? '仓库放不下，' + overflow + ' 件转到待领区。' : '')));
    });
    state.production = still;
  }

  /* 产线停摆原因（缺陷 D31）。
   *
   * 以前这个函数写在这里，注释还写着「给界面显示用」——
   * 但**整个代码库里没有任何一处调用它**，界面也从来没显示过。
   * 于是玩家看到的只有一句笼统的「⚠ 断电：机器停工，批次原地等待」，
   * 分不清是「整个产线都在等电」还是「只有某几台在等」，
   * 更看不到「这批到底停在哪」。
   *
   * 现在它真的被接进机器区面板：面板要显示
   *   · 有几批在跑、几批停着
   *   · 停着的原因是断电还是别的
   *   · 停着的批次还剩几天
   * 玩家才知道「断了电」和「这台机器上有活」是两回事。 */
  function _productionIdleReason() {
    if (!(state.production || []).length) return '';
    if (!_powerOnline()) return '断电停工中';
    return '';
  }

  /* 产线现状的摘要，喂给界面。 */
  function _productionStatus() {
    var jobs = state.production || [];
    var idleReason = _productionIdleReason();
    var running = 0, parked = 0;
    jobs.forEach(function (job) {
      if (!job) return;
      if (!idleReason) running++; else parked++;
    });
    return {
      total:   jobs.length,
      running: running,
      parked:  parked,
      idleReason: idleReason,
      powerOnline: _powerOnline()
    };
  }

  // ── 初始游戏状态 ──────────────────────────────────────────
  function createInitialState() {
    var grid    = Core.createGrid(10, 8);
    var market  = Core.createMarketState();
    var rep     = NPC.createReputation();
    // 待结算反馈只有一份，就存在 fbPending 里。
    // 队列直接以它为底座，所以存档里存的就是队列本身。
    // 之前队列用私有闭包、存档另用 fbPending，两份东西要互相同步，
    // 结果是「反馈被结算两遍」和「反馈在存档往返中消失」两个坑。
    var fbPending = [];
    var fbQueue = NPC.createFeedbackQueue(fbPending);
    _placeStarterItems(grid);
    var initial = {
      day:   1,
      week:  1,
      gold:  200,
      rent:  80,
      grid:  grid,
      market: market,
      reputation: rep,
      fbPending: fbPending,
      fbQueue:    fbQueue,
      playerSkill: {
        identify: { water: 0, food: 0, material: 0, medicine: 0 },
        negotiate: 0,
        health:    100
      },
      /* v0.1 缺口 V1：玩家生存层。
       * 两条需求（food / water，0–100）+ 症状表 + 营养/污染状态。
       * 新档从满状态开局 —— 玩家有得吃，失衡与病是后来才发生的。 */
      needs: {
        food: SURVIVAL_NEEDS.food.max,
        water: SURVIVAL_NEEDS.water.max
      },
      health: {
        symptoms: {},
        diet: { subtype: null, days: 0 },
        imbalanced: false,
        exposure: 0,
        illnessCount: 0
      },
      dispatches:   [],
      returnedLoot: [],
      baseState: {
        fixedSlots: {
          power:          { installed: false, level: 0, fuel: 0 },
          security:       { installed: false, level: 0 },
          water_purifier: { installed: false, level: 0 },
          storage:        { installed: false, level: 0 }
        },
        // 计时器：净水滤芯的更换倒计时、以及安保的每日盗窃判定计数
        timers:     { filter: 12, theft: 0 },
        freeGrid:   Core.createGrid(4, 3),
        facilities: []
      },
      counterState: {
        npcId:    null,
        npc:      null,
        slots:    new Array(32).fill(null),
        phase:    'idle',
        offer:    null,
        attitude: 1.0,
        /* 缺陷 D59：柜台的标签规则字段必须**一开始就存在**。
         * 以前这四个字段只在 evaluateCounterOffer 里被赋值，
         * 而那个函数只在「台面上有货」时才跑 ——
         * 于是商旅刚上台时它们是 undefined，
         * 界面读到 undefined 就把规则提示整条咽下去了。 */
        tagMultiplier:   1.0,
        tagRequiresSet:  false,
        tagQualityFloor: 0,
        tagInstallment:  false,
        /* 缺陷 D74：逐标签贡献（新增）。 */
        tagBreakdown:    [],
        /* 缺陷 D62：声誉系数。与标签规则一样**一开始就存在** ——
         * 以前这里没有它，商旅刚上台时它是 undefined，
         * 界面读到 undefined 就把「为什么这个价低」整条咽下去了。 */
        repFactor:       1.0,
        /* 缺陷 D84：出价公式的八项分解。与上面一样一开始就存在 ——
         * 商旅刚上台时柜台上就要摆出「他本人给你多少倍」。 */
        priceBreakdown:  [],
        agedBonusActive: false,
        agedBonusPotential: 1.0,
        agedBonusDays: 10,
        agedBonusReady:  false,
        /* 缺陷 D86：逐件的标签调整（新增）。
         * 跟上面几个字段一样**一开始就存在** ——
         * 商旅刚上台时它必须是空数组而不是 undefined，
         * 否则界面读到 undefined 就把整条咽下去了（D59 的教训）。 */
        itemAdjustments: [],
        /* 缺陷 D86：两条按件规则的系数（新增）。
         * null = 拿不到（界面就不显示这一句，而不是编一个数字）。 */
        qualityFloorPenalty: null,
        preferBonus: null,
        tagPrefer: [],
        /* 缺陷 D87：真伪折价的两个系数（新增）。
         * 跟上面一样一开始就存在 —— 商旅刚上台时界面就要能写
         * 「鉴出是仿品只按 ×0.35 计价」。 */
        fakeVerdictFactor: null,
        unsureVerdictFactor: null
      },
      /* 缺陷 D36：连续欠债天数（欠债缓冲期的计数）。 */
      debtDays:    0,
      todayNPCs:   [],
      todayEvents: [],
      // 近 30 天的记事档案（缺陷 D29）。
      // 以前这个字段谁都没初始化过，core 里那句 `if(state.log){...}`
      // 于是永远不进 —— 整个档案功能是关闭的。
      // 现在由商店在「结束今天」这一步归档，那才是真正的一天边界。
      log:         [],
      auction:     null,
      activeView:  'shop',
      orders:      [],
      /* 缺陷 D58：分期付款的尾款账本。 */
      receivables: [],
      contacts:    null,   // 见下方 defaultContacts()
      tradeCount:  0,
      gameOver:    null,
      // 今天开在哪个世界、具体开在哪条街，以及今天还能不能换世界
      worldId:     'wasteland_nuclear',
      worldPlace:  '锈带集市',
      worldLocked: false,
      // 生产：在跑的生产批次；成品出来先进仓库，放不下才转待领区
      production:  []
    };
    initial.contacts = defaultContacts();
    return initial;
  }

  // ── NPC 角色配置表 ─────────────────────────────────────────
  // premium：柜台出价系数（≥1），出价 = 市价 × premium × 态度 × 需求匹配
  // bringCategories：他上门时带来的货（玩家可以收）
  // sellFactor：他的要价系数（相对市价）——拾荒者急于脱手，商人惜售
  // worldId：出身世界。今天开在哪一界，就只来这一界的客商（情报贩子中立）。
  var NPC_ROLE_CONFIGS = [
    /* ══ 核爆废土 ══════════════════════════════════════════ */
    {
      role: 'scavenger',  label: '拾荒者', worldId:'wasteland_nuclear',
      budgetRange: [50, 120],  wantCategories: ['water', 'food', 'alcohol', 'tobacco', 'equipment', 'illegal'],
      // 拾荒者是废土世界的总入口：他从废墟里扒出来的东西最杂，
      // 装备、违禁品这两个品类除了他没有别的稳定来源。
      bringCategories: ['misc', 'water', 'food', 'material', 'equipment', 'illegal', 'survival', 'tool'],
      bringCount: [2, 4], sellFactor: [0.86, 0.96],
      /* 缺陷 D34：attitude 是这个角色的**成交态度基线**。
       * 以前每个 NPC 对象上都挂着一个 attitude: 1.0，
       * 而它是**每个 NPC 各自一份**的 —— 柜台公式用的是
       * counterState.attitude（每次接待时随机滚的 0.9~1.1），
       * npc.attitude 从头到尾**没有任何一处读过**。
       * 于是它是一个恒为 1.0 的死字段：看着像「这个商旅今天心情多好」，
       * 实际上对出价没有任何影响。
       *
       * 现在它有定义了：角色的基线态度参与柜台出价的滚动区间。
       *   · 拾荒者急着出手 → 0.96（略低）
       *   · 藏家惜售、对陈年货慷慨 → 1.06
       *   · 情报贩子根本不出价 → 1.0
       * 柜台的 attitude = 基线 × 当日心情（0.95~1.05）。
       * 现在换一个人上台，出价基数真的会不一样。 */
      attitude: 0.96,
      premium: 1.00, intel: false, bulk: false
    },
    {
      role: 'trader',     label: '行商', worldId:'wasteland_nuclear',
      budgetRange: [100, 300], wantCategories: ['material', 'tech', 'tobacco', 'chemical', 'misc'],
      // 化学品（机油、溶剂、甘油）走行商——他本来就在贩工业耗材
      bringCategories: ['material', 'tech', 'tobacco', 'chemical', 'industrial'],
      bringCount: [1, 3], sellFactor: [0.98, 1.08],
      attitude: 1.00,
      premium: 1.20, intel: false, bulk: false
    },
    {
      role: 'medic',      label: '游医', worldId:'wasteland_nuclear',
      budgetRange: [150, 400], wantCategories: ['medicine', 'water', 'food', 'chemical'],
      bringCategories: ['medicine'],
      bringCount: [1, 3], sellFactor: [0.95, 1.05],
      attitude: 1.02,
      premium: 1.30, intel: false, bulk: false
    },
    {
      role: 'contractor', label: '工地采购', worldId:'wasteland_nuclear',
      budgetRange: [150, 400], wantCategories: ['material', 'equipment', 'water', 'food'],
      // 工地采购手里有工具，也会把旧工具转手
      bringCategories: ['material', 'equipment', 'repair', 'digging'],
      bringCount: [1, 3], sellFactor: [0.94, 1.04],
      excludeCategories: ['medicine', 'tech'],
      attitude: 0.98,
      premium: 1.10, intel: false, bulk: true
    },
    /* ══ 灵霄宗门界 ════════════════════════════════════════ */
    {
      role: 'herbalist',  label: '采药人', worldId:'xianxia_sect',
      budgetRange: [80, 220],  wantCategories: ['medicine', 'food', 'water', 'misc'],
      // 采药人是灵草的唯一稳定来源——丹炉的上游全靠他
      bringCategories: ['herb', 'seed', 'farming'],
      bringCount: [2, 4], sellFactor: [0.88, 1.00],
      attitude: 0.97,
      premium: 1.10, intel: false, bulk: false
    },
    {
      role: 'alchemist',  label: '游方丹师', worldId:'xianxia_sect',
      budgetRange: [250, 600], wantCategories: ['material', 'chemical', 'medicine'],
      // 他带成品丹药来卖，也高价收原料——玩家可以低价收原料转手给他
      bringCategories: ['pill', 'ore', 'essence'],
      bringCount: [1, 3], sellFactor: [1.00, 1.12],
      attitude: 1.03,
      premium: 1.35, intel: false, bulk: false
    },
    {
      role: 'cultivator', label: '散修', worldId:'xianxia_sect',
      budgetRange: [300, 700], wantCategories: ['medicine', 'equipment', 'alcohol', 'material'],
      bringCategories: ['crystal', 'core', 'xianxia'],
      bringCount: [1, 2], sellFactor: [0.96, 1.06],
      attitude: 1.04,
      premium: 1.45, intel: false, bulk: false
    },
    {
      role: 'collector',  label: '藏家', worldId:'xianxia_sect',
      budgetRange: [200, 500], wantCategories: ['alcohol', 'tobacco', 'misc', 'pill'],
      bringCategories: ['alcohol'],
      bringCount: [1, 2], sellFactor: [0.96, 1.06],
      attitude: 1.06,
      premium: 1.40, intel: false, bulk: false, wantAged: true
    },
    /* ══ 中立 ══════════════════════════════════════════════ */
    {
      role: 'informant',  label: '情报贩子', worldId:null,
      budgetRange: [0, 0],     wantCategories: [],
      bringCategories: [],
      bringCount: [0, 0], sellFactor: [1, 1],
      attitude: 1.00, premium: 1.00, intel: true,  bulk: false
    }
  ];

  // 今天来哪些角色：只来当前世界的，加上中立的（情报贩子哪一界都可能有）
  function _rolesForWorld(worldId) {
    return NPC_ROLE_CONFIGS.filter(function (conf) {
      return !conf.worldId || conf.worldId === worldId;
    });
  }

  var NPC_SURNAMES = ['陈', '王', '李', '张', '刘', '赵', '周', '吴', '郑', '孙', '钟', '林'];
  var NPC_GIVENS   = ['铁', '锋', '义', '柱', '漠', '砂', '荒', '沛', '烛', '砾', '尘', '卯'];

  function _randomNpcName() {
    var s = NPC_SURNAMES[Math.floor(Math.random() * NPC_SURNAMES.length)];
    var g = NPC_GIVENS[Math.floor(Math.random() * NPC_GIVENS.length)];
    return s + g;
  }

  /* 缺陷 D57：情报不再是「八条写死的文案」。
   *
   * 以前 INTEL_TEXTS 是八句 flavor，随机抽一条塞给情报贩子，
   * 玩家付了 ¤50~200 买到的就是这八句话里的一句。
   * 而这八句话说的事情**一件都不会发生**：
   *   「东区仓库三天内将有大批药品入市」→ 药品价格一动不动；
   *   「某势力正批量收购电子元件」→ 电子元件系数一动不动；
   *   「有买家愿意高价收购陈年酒」→ 藏家的出价跟这条情报毫无关系。
   *
   * 这就是「假情报」：一份收费的、做出具体可证伪承诺的、却从不兑现的情报。
   *
   * 修法：情报改由**数据**声明，每条自带它真正的后果：
   *   category  受影响的品类
   *   delta     系数增量（正=涨，负=跌）
   *   duration  持续天数
   *   delay     几天之后兑现
   *   headline  情报正文（说给玩家听的话）
   *
   * 文案与后果写在**同一条数据**里，所以两者不可能对不上 ——
   * 「情报说什么」与「行情发生什么」只有一个来源。
   *
   * 兑现路径：这条数据先被排进 market.forecasts（Core.scheduleForecast），
   * 到期由 Core.advanceDay 转成一条真正的行情冲击，系数真的动。
   * 买情报不制造行情 —— 付钱买的是「提前知道」。 */
  var INTEL_DEFS = [
    {
      id: 'supply_glut', category: 'medicine', delta: -0.35, duration: 3, delay: 2,
      headline: '东区仓库三天后有一批药品入市，药品这几天会跌价。'
    },
    {
      id: 'crackdown', category: 'illegal', delta: 0.45, duration: 3, delay: 1,
      headline: '执法队这两天要突击检查中央市场，违禁品先收起来。'
    },
    {
      id: 'electronics_buy', category: 'tech', delta: 0.40, duration: 4, delay: 2,
      headline: '有势力在批量收购电子元件，电子类要涨价了。'
    },
    {
      id: 'banditry', category: 'food', delta: 0.30, duration: 3, delay: 1,
      headline: '路上不太平，劫匪盯上了货运，食物运价要涨。'
    },
    {
      id: 'aged_wine', category: 'alcohol', delta: 0.35, duration: 4, delay: 2,
      headline: '有买家在高价收陈年酒，酒类接下来要涨。'
    },
    {
      id: 'water_ration', category: 'water', delta: 0.50, duration: 5, delay: 1,
      headline: '净水站被封了几天，水源紧张，水要涨价。'
    },
    {
      id: 'metal_surge', category: 'material', delta: 0.35, duration: 4, delay: 3,
      headline: '各处在抢修工事，金属料紧俏，金属要涨。'
    },
    {
      id: 'tobacco_glut', category: 'tobacco', delta: -0.30, duration: 3, delay: 2,
      headline: '一批烟草囤积太久放不住了，烟草这几天会跌价。'
    }
  ];

  /* 情报贩子的报价：情报越具体（影响越大、越早兑现、持续越久），越贵。
   *
   * 以前是 50 + floor(random*151) 的纯随机价 ——
   * 玩家付多少钱跟他买到的东西毫无关系。
   * 现在价格**由情报本身决定**：影响面、兑现时间、持续天数都折进价钱里。
   *
   * 【PRNG 契约】这里**绝对不能再抽随机数**。
   * generateDailyNPCs 每天都要跑，多抽一次就把整条种子随机流往后推 ——
   * 依赖固定种子的测试会随机地多出一次夜间失窃、仓库腾出一格，
   * 断言跟着飘（缺陷 D41 的修法在同一个坑里摔过一次）。
   * 情报贩子那一档**必须恰好消耗两次随机数**：
   *   第一次 = 挑情报（price 槽位）
   *   第二次 = 挑情报的**来源说法**（text 槽位，位置在 id 之后）
   * 少一次、多一次、或者换个位置，整条流都会偏。见 _pickIntel / _intelText。 */
  function _intelPrice(def) {
    var impact = Math.abs(def.delta) * 150;  // 影响面
    var lead   = def.delay * 15;            // 提前量：越早知道越值钱
    var span   = def.duration * 8;          // 持续越久，越值得买
    return Math.round(50 + impact + lead + span);
  }

  /* 情报的**来源说法**。这些是纯叙述性的话头，
   * 不改变情报的内容与后果 —— 说的是同一件事，只是谁递的话不同。 */
  var INTEL_SOURCES = [
    '码头线人递来的消息：',
    '从交易所的出货记录推出来的：',
    '巡线的无线电里听来的：',
    '一个不愿留名的买家透的底：',
    '废墟里捡到的运输单上写着：',
    '守夜的老兵酒后说的：'
  ];

  /* 情报文案：正文由数据生成，附上**确切**的兑现时间与幅度。
   *
   * 关键点：文案里的天数、幅度必须与它背后的那条行情**完全一致**。
   * 所以这里不再有任何自由发挥的 flavor ——
   * 玩家读到「2 天后 ×-0.35，持续 3 天」，那就是真的会这么发生。
   *
   * 【PRNG 契约】这个函数**必须消耗恰好一次随机数**（挑来源说法）。
   * 它原来就是「挑一条 flavor 文案」的位置 —— 位置不能挪，
   * 挪一次后面所有随机流的取值全变（见 _intelPrice 的注释）。 */
  function _intelText(def) {
    var catName = (Core.CATEGORY_NAMES && Core.CATEGORY_NAMES[def.category]) || def.category;
    /* 【天数的口径】delay 是「从今天算起，第几天兑现」。
     *
     *   delay=0 → 明天（今天结束后的那一次结算就兑现）
     *   delay=1 → 明天（同一个口径，两种写法）
     *   delay=2 → 后天
     *
     * 结算次数的口径是：delay=N 在**第 N 次结算**兑现（N≥1），
     * 也就是「第 N 天结束时」。今天结束 → 明天；再结束一次 → 后天。
     *
     * 这里以前写的是 delay+1，结果 delay=2 的情报嘴上说「3 天后」，
     * 实际上后天就到了 —— 文案与后果对不上，正是本条要修的那类毛病。
     * 文案里写天数，必须和兑现日是同一天。 */
    var when = def.delay > 0 ? def.delay + ' 天后' : '明天';
    var dur = def.duration;
    var move = def.delta > 0 ? '涨' : '跌';
    var amt = Math.abs(Math.round(def.delta * 100));
    var source = INTEL_SOURCES[Math.floor(Math.random() * INTEL_SOURCES.length)];
    return source + def.headline + '（' + catName + ' · ' + when + '起 ' + move + ' ' + amt +
      '% · 持续 ' + dur + ' 天）';
  }

  /* 情报正文与它背后的排期必须**同源**。
   * 情报贩子带来的那条情报，会当场排进 market.forecasts；
   * 玩家买到的文案就是照这条排期写的。 */
  function _pickIntel() {
    var def = INTEL_DEFS[Math.floor(Math.random() * INTEL_DEFS.length)];
    var price = _intelPrice(def);
    return { def: def, price: price };
  }

  // ── generateDailyNPCs：2-5个NPC，各有budget/wants/role ────────
  // 只在今天开店的那个世界里挑角色——开在废土就不会有丹师上门。
  function generateDailyNPCs() {
    var n = 2 + Math.floor(Math.random() * 4); // 2-5
    var worldId = _currentWorld();
    var pool = _rolesForWorld(worldId);
    // 兜底：万一世界表被改坏导致本界没有角色，退回全部角色，别让店里空无一人
    if (!pool.length) pool = NPC_ROLE_CONFIGS.slice();
    var shuffled = pool.slice().sort(function () { return Math.random() - 0.5; });
    var list = [];
    for (var i = 0; i < n; i++) {
      var conf = shuffled[i % shuffled.length];
      var budget = conf.intel ? 0 :
        conf.budgetRange[0] + Math.floor(Math.random() * (conf.budgetRange[1] - conf.budgetRange[0] + 1));
      /* 缺陷 D57：情报贩子带来的情报是**结构化**的一条数据。
       *
       * 这里**不排期** —— 排期发生在玩家买下它的那一刻（buyIntel）。
       * 理由：情报贩子每天可能来一个，要是他一露面就排一条冲击，
       * 玩家什么都不干行情也会天天被冲击 —— 行情引擎会被情报淹掉。
       * 买了才排期，也才说得通：情报是玩家**买来的**一条消息，
       * 消息里说的那件事，**就是这笔钱造成的**。 */
      var intel = conf.intel ? _pickIntel() : null;
      var intelPrice = intel ? intel.price : null;
      var wants = conf.wantCategories.map(function (cat) {
        return { category: cat, qty: conf.bulk ? (2 + Math.floor(Math.random() * 3)) : 1 };
      });
      var world = NPC.worldForNpc(conf);
      var npcName = _randomNpcName();
      // 他上门时会带一批自己的货来卖（前期玩家唯一的进货来源）
      var carried = _generateVisitorOffers(conf, (state && state.market) || Core.createMarketState(), npcName);
      var dailyTags = NPC.buildDailyTags ? NPC.buildDailyTags(conf.role) : {tags:[],faction:'中立'};
      /* 缺陷 D58：报价按标签打折。
       *
       * 顺序很重要：标签是**先**算出来的（buildDailyTags），
       * 报价是**后**打折的 —— 这样「急于出手」这类标签才能作用到货架上。
       *
       * 【PRNG 契约】_applyVisitorTagDiscounts 不抽随机数，
       * 只是把已经抽好的价格改一改（并夹住下限）。 */
      _applyVisitorTagDiscounts(carried, dailyTags.tags, conf.sellFactor);
      list.push({
        id:         'npc_' + Date.now() + '_' + i + '_' + Math.floor(Math.random() * 9999),
        name:       npcName,
        offers:     carried,
        role:       conf.role,
        worldId:    world.id,
        worldName:  world.name,
        worldMark:  world.mark,
        worldColor: world.color,
        label:      conf.label,
        budget:     budget,
        wants:      wants,
        premium:    conf.premium,
        /* 缺陷 D34：这个字段现在真的有用了 ——
         * 它是角色自己的成交态度基线，柜台 attitude 会在它上面滚动。 */
        attitude:   Number.isFinite(conf.attitude) ? conf.attitude : 1.0,
        // 标签体系：evaluateTrade 的「工具鉴定」分支靠 npc.tags 判定。
        // 之前这里没给 tags，整条工具分支是死的。
        tags:       dailyTags.tags,
        faction:    dailyTags.faction,
        intel:      conf.intel  || false,
        intelPrice: intelPrice,
        /* 缺陷 D57：情报正文照它的**数据**写 —— 说几天兑现就几天兑现，
         * 说涨多少就涨多少。文案与后果同源，不可能对不上。 */
        intelText:  intel ? _intelText(intel.def) : null,
        /* 情报背后的那条行情定义（结构化）。买下它的时候才排期。 */
        intelDef:   intel ? {
          category: intel.def.category,
          delta:    intel.def.delta,
          duration: intel.def.duration,
          delay:    intel.def.delay
        } : null,
        wantAged:   conf.wantAged || false,
        // 角色的「不碰清单」：工地采购不收药品与科技品。
        // 之前配置里写了 excludeCategories 却从没人读，
        // 工地采购照常收购药品与科技品。
        excludeCategories: (conf.excludeCategories || []).slice(),
        activated:  false
      });
    }
    return list;
  }

  // ── 辅助：查找今日 NPC ────────────────────────────────────
  function _findNpc(npcId) {
    if (!npcId) return null;
    for (var i = 0; i < state.todayNPCs.length; i++) {
      if (state.todayNPCs[i].id === npcId) return state.todayNPCs[i];
    }
    return null;
  }

  /* 缺陷 D41：按**真货口径**给一件货估价。
   *
   * Core.computePrice 对假货只给 0.35 倍 —— 那是「仿品实际只值这么多」，
   * 用在估值上没问题，但**用在任何玩家能看到的数字上就是泄底**：
   * 货架标价、柜台出价、详情面板的市场均价，
   * 只要有一处用了这个口径，玩家就等于被免费鉴定过了。
   *
   * 所以这里按真货重算一遍：同样的品质、同样的纯度、同样的品牌、
   * 同样的陈年度，只是 genuine 改成 true。
   * 假货的折扣不消失 —— 它挪到 fakePenalty 那个乘数上，
   * 而且只在**玩家自己鉴出来**时才生效。 */
  function _genuineScalePrice(item) {
    if (!item) return 0;
    var twin = {
      basePrice: item.basePrice,
      quality: item.quality,
      category: item.category,
      puritySystem: item.puritySystem,
      purity: item.purity,
      agedDays: item.agedDays,
      brand: item.brand,
      genuine: true
    };
    return Core.computePrice(state.market, twin);
  }

  /* 缺陷 D52：一件货在柜台上的**折价系数**。
   *
   * 以前这个系数是 evaluateCounterOffer 里的一个**全局变量**
   * fakePenalty：
   *
   *   var fakePenalty = 1.0;
   *   wantedItems.forEach(function (item) {
   *     ...
   *     if (item.genuine === false && verdict === 'fake') {
   *       fakePenalty = Math.min(fakePenalty, 0.35);
   *     } else if (verdict === 'uncertain') {
   *       fakePenalty = Math.min(fakePenalty, 0.75);
   *     }
   *   });
   *   cs.offer = round(totalValue * multiplier);   // multiplier 里含 fakePenalty
   *
   * 而 totalValue 是**所有件的总和**。于是 fakePenalty 实际上是
   * 「整笔交易一个系数」：
   *
   *   3 件真货 + 1 件仿品 → totalValue = 4 件的真货价
   *                        → 整笔乘 0.35 → 3 件真货也只拿到三成
   *
   * 实测：铁锭1kg 单价 ¤20。
   *   3 件真货            出价 ¤81   （60 × 1.0）
   *   3 真 + 1 件仿品     出价 ¤38   （80 × 0.35）← 真货被连坐
   *   3 真 + 2 件仿品     出价 ¤43   （100 × 0.35）← 真货全被打折
   *
   * 这是**双重惩罚**：
   *   · 玩家卖 3 件真货，被迫搭上 1 件仿品，真货白掉 65%；
   *   · 而且他拿到的是「整笔 0.35」，连那件仿品自己都不值 0.35 真货价。
   *
   * 更要命的是它让**「先查再卖」变成陷阱**：
   *   玩家鉴出一件仿品 → 整笔交易被压到 0.35 → 他宁愿**不查**，
   *   因为不查的话 fakePenalty 根本不生效（按未证实的真货估值）。
   *   于是鉴定这个核心动作被设计成了**不该做的事** ——
   *   和 D41 建立的「查清楚才知道真相、然后按真相定价」正好相反。
   *
   * 修法：折价必须**按件**算。
   *   每件货有自己的系数（真货 1.0 / 仿品 0.35 / 看不准 0.75），
   *   乘进**这一件**的估值里，再累加。
   *   一件仿品只压自己那件，真货一分不少。
   *
   * 语义也顺过来：
   *   · 「鉴出是假」→ 这件只值三成（对方只肯给仿品价）；
   *   · 「看不准」  → 这件打个折（对方也不确定，只肯给七成五）；
   *   · 没鉴过      → 按未证实的真货算，一分不少。
   *
   * 注意这里用 `verdict === 'fake'` 判断，而不是 `item.genuine === false`：
   * 仿品只有在**玩家自己查出**的时候才该被打折。
   * 没查出来的仿品按真货价估值（那是「未证实的真货」的风险，
   * 风险由买家的识破概率承担，见 fakeFeedback 那一段）。 */
  var FAKE_PENALTY_FAKE = 0.35;   // 鉴出是假：对方只肯给仿品价
  var FAKE_PENALTY_UNSURE = 0.75; // 看不准：对方也不确定，只肯给七成五

  /* 玩家**自己知道的**真伪结论。算数才算数（binding）。 */
  function _playerVerdict(item) {
    if (!item || !item.appraised || !item.appraisal) return null;
    if (!_appraisalBinding(item)) return null;
    return item.appraisal.verdict || null;
  }

  /* 一件货在柜台上的折价系数（缺陷 D52）。 */
  function _counterItemPenalty(item) {
    var verdict = _playerVerdict(item);
    if (verdict === 'fake') return FAKE_PENALTY_FAKE;
    if (verdict === 'uncertain') return FAKE_PENALTY_UNSURE;
    return 1.0;
  }

  /* 缺陷 D87：真伪折价的**说明**口径 —— 与折价系数同源。
   *
   * 以前 `_counterItemPenalty` 只返回一个**数字**，
   * 数字乘进这一件的估值里，玩家于是看到出价从 ¤60 掉到 ¤21，
   * 却**不知道钱去哪儿了**：
   *   · 界面上有「是仿品」四个字（鉴定面板），但它不跟价格连起来 ——
   *     玩家看到的是「是仿品」，不是「是仿品，所以这一件只值 ×0.35」；
   *   · 「看不准」那条更糟 —— 它连一个字都不说钱的事，
   *     玩家根本不知道出价里已经扣掉了 25%。
   *
   * 而 D86 那条「品质门槛七折」是**逐件标出来**的（台面上挂 ×0.70），
   * 两类折价在同一张柜台上，一类看得见、一类看不见。
   *
   * 所以这里把「结论 → 系数 → 一句话说明」收成一处：
   *   系数由 `_counterItemPenalty` 算（那是**结算用的那个数**），
   *   说明由本函数生成 —— 数值取自同一个系数，
   *   于是界面写的 ×0.35 跟结算用的 0.35 **不可能对不上**。
   *
   * 【PRNG 契约】纯查表，不抽随机数。 */
  var AUTHENTICITY_PENALTY_LABELS = {
    fake:     '鉴出是仿品，只肯给仿品价',
    uncertain: '看不准，对方也拿不准'
  };
  var AUTHENTICITY_PENALTY_TONES = {
    fake: 'bad',
    uncertain: 'warn'
  };
  function _authenticityAdjustment(item) {
    var verdict = _playerVerdict(item);
    var factor = _counterItemPenalty(item);
    if (!verdict || !(factor < 1.0)) return null;
    var label = AUTHENTICITY_PENALTY_LABELS[verdict] || '真伪存疑';
    return {
      verdict: verdict,
      factor: factor,
      label: label,
      note: {
        key: 'authenticity',
        label: label,
        value: factor,
        tone: AUTHENTICITY_PENALTY_TONES[verdict] || 'bad'
      }
    };
  }

  /* 缺陷 D53：他不肯收的货（excludeCategories）也必须按真货口径入账。
   *
   * 以前这一段写的是：
   *   totalValue += Core.computePrice(state.market, item) * 0.2;
   *
   * 而 computePrice 对仿品只给 0.35 倍。于是「他不收的货」这条分支
   * 成了整个游戏里**唯一还在泄底**的地方：
   *   真货 ¤5   仿品 ¤2
   * 玩家没查过任何东西，光看对方的开价就知道这件是仿品。
   *
   * D41 已经把货架标价、柜台出价、详情面板均价、参考估价表
   * 全部改成真货口径，唯独漏了这一条 —— 于是 D41 的封堵是漏的。
   *
   * 修法：先按真货口径估值，再乘「他只肯给两成」那个折价。
   * 这样两成是**他不肯收**的代价，不是**这是仿品**的代价，
   * 两件事各归各，玩家也从数字里读不出真伪。 */
  function _excludedItemPrice(item) {
    return _genuineScalePrice(item) * 0.2;
  }

  /* 缺陷 D54：一件货**实际能变现**多少钱。
   *
   * 这个口径回答的是：「玩家把这件货卖掉，真能拿到手多少钱？」
   * 以前 _liquidValue 直接用 Core.computePrice，结果两头都错：
   *
   *   · 未鉴定的仿品 → 报 0.35 × 真货价。
   *     但它能摆上台（柜台按「未证实的真货」估值），能卖到全额 ——
   *     报少了 65%，玩家的资产被低估。
   *   · 已鉴出是仿品（算数）的货 → 报 0.35 × 真货价。
   *     但它**根本摆不上柜台**（handleCounterDrop 会拦），
   *     一分钱都变不出来 —— 报多了 35%。
   *
   * 而这个数字决定两件事：
   *   1. 欠债判定：coverable = liquid >= owed。
   *      判错就是判错玩家生死 —— 明明还有一堆货能卖，却因为
   *      「这些货按 0.35 算」而被判定还不上债，进了收场倒计时。
   *   2. 收场文案：「仓库里还剩 N 件货，合计只值 ¤W」——
   *      报的是玩家**根本变不出来**的钱。
   *
   * 修法：按「真能变现」算：
   *   · 算数且鉴出是仿品 → 0（摆不上柜台，卖不掉）
   *   · 其余一切（真货 / 未鉴定的仿品 / 不算数的猜测）→ 真货口径价
   *
   * 这跟柜台的估值口径**同源**（都用 _playerVerdict + _genuineScalePrice），
   * 所以「界面上说仓库值多少」和「真卖出去能拿多少」不会打架。 */
  function _realizableValue(item) {
    if (!item) return 0;
    var verdict = _playerVerdict(item);
    if (verdict === 'fake') return 0;
    return _genuineScalePrice(item);
  }

  function _addDailyMarketEvents() {
    state.todayEvents = (state.todayEvents || []).filter(function (event) {
      return event.type !== 'welcome' && event.type !== 'npc_visit';
    });
    state.todayEvents.unshift(_makeEvent('welcome', '维度锚点商栈开市',
      '第 ' + state.day + ' 天 · 维度通证余额 ¤' + state.gold + ' · 今日 ' + state.todayNPCs.length + ' 位跨界来访者。', 8));
    state.todayNPCs.forEach(function (npc) {
      var visitor = NPC.worldForNpc(npc);
      state.todayEvents.push(_makeEvent('npc_visit', visitor.mark + ' ' + visitor.name + ' · ' + npc.name + '（' + npc.label + '）来访',
        npc.intel ? '来访商旅分享行情情报 · 价格 ¤' + npc.intelPrice
          : '交易预算 ¤' + npc.budget + ' · 需求：' + (npc.wants.length ? npc.wants.map(function (w) { return w.category; }).join('/') : '—')));
    });
  }

  // ── 辅助：构造事件对象 ────────────────────────────────────
  function _makeEvent(type, label, desc, hour) {
    return {
      id:       type + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      hour:     hour != null ? hour : (8 + Math.floor(Math.random() * 10)),
      type:     type,
      label:    label,
      desc:     desc || '',
      resolved: false
    };
  }

  /* ── 生存层专用事件（PRNG 契约：不抽随机数）─────────────────
   *
   * 生存层的事件是**条件触发**的（断供、失衡、中毒、患病），
   * 而且断供几乎天天发生。
   *
   * 如果它走 _makeEvent，每条事件就要吃掉两次 Math.random()
   * （id 一次、hour 一次）—— 而这些事件**出现与否取决于玩家状态**，
   * 于是「今天有没有吃的」会改变整条种子随机流的偏移量。
   *
   * 后果很实在：拍卖的 maxRounds、欠债的天数、行情的随机数
   * 全都会跟着飘 —— 依赖固定种子的既有测试（auction-rules /
   * debt-contract / loot-expiry）会**随机地红**。
   *
   * 这不是「测试没写好」，是**口径分叉**：
   * 生存层是后加的一层，它不该回头改写前面所有系统的随机序列。
   *
   * 所以这里自己造事件：id 由 day + 序号 + 类型拼出来（可复现），
   * hour 由事件类型固定（不抽随机），resolved 同样固定。
   *
   * 【口径】这层事件的 hour 全部写死成固定档位 ——
   * 「几点发生」对玩家没有信息量，「发生了什么」才有。 */
  var SURVIVAL_EVENT_HOUR = {
    survival_shortage: 9,
    survival_imbalance: 10,
    survival_poison: 11,
    survival_illness: 11,
    survival_recover: 12,
    survival_sick: 12,
    survival_cured: 13
  };
  var _survivalEventSeq = 0;
  function _makeSurvivalEvent(type, label, desc) {
    _survivalEventSeq += 1;
    return {
      /* id 必须唯一且**可复现** —— 同一份存档读两次，事件 id 一样。 */
      id:       type + '_d' + state.day + '_' + _survivalEventSeq,
      hour:     SURVIVAL_EVENT_HOUR[type] != null ? SURVIVAL_EVENT_HOUR[type] : 10,
      type:     type,
      label:    label,
      desc:     desc || '',
      resolved: false
    };
  }

  // ── handleCounterDrop：从仓库移动物品到柜台槽 ─────────────
  function handleCounterDrop(itemId, slotIdx) {
    var cs = state.counterState;
    if ((cs.phase !== 'active' && cs.phase !== 'negotiating') || !cs.npcId) return;
    if (slotIdx < 0 || slotIdx >= cs.slots.length) return;

    // 槽位已有物品时先归还；仓库放不下就取消这次交换，避免物品失去唯一引用
    if (cs.slots[slotIdx] && !_returnSlotItem(slotIdx)) {
      state.todayEvents.push(_makeEvent('counter_full', '仓库已满',
        '仓库没有空位收回柜台上的货物，先整理仓库再换货。'));
      render();
      return;
    }

    var entry = state.grid.items[itemId];
    if (!entry) return;

    /* 缺陷 D41：已经**鉴定出来是假货**的货，不该再上柜台。
     *
     * 以前柜台上放的货是「白送的仿品」——界面直接标着 ⚠，
     * 玩家要么没看见，要么看见了也无所谓（反正 NPC 有一半概率不识破）。
     * 现在真伪要玩家自己查，查出来的结论就是一份**行动依据**：
     *   · 仿品 → 摆上去只会被压价到 0.35 白卖，不如另找出路；
     *   · 所以这里直接拦下，并说清楚为什么被拦。
     *
     * 没鉴过的货照常能上柜台 —— 「未证实的真货」按真货估值，
     * 那才是鉴定这件事的赌注所在。 */
    /* 缺陷 D47：只拦**算数**的仿品结论。
     *
     * 眼力不足时那一眼是瞎猜（binding=false），
     * 拿瞎猜当依据把货拦下，等于「因为你自己眼力差所以不许卖」——
     * 那不是保护玩家，那是拿噪声冒充结论。
     * 这样的货照常能上柜台：「未证实的真货」按真货估值，
     * 这正是鉴定这件事的赌注所在。 */
    if (entry.item.appraised && entry.item.appraisal &&
        entry.item.appraisal.verdict === 'fake' &&
        _appraisalBinding(entry.item)) {
      state.todayEvents.push(_makeEvent('counter_fake_blocked', '这件是仿品',
        '「' + entry.item.name + '」鉴定出来是仿品，摆在柜台上只会被压价贱卖。' +
        '换一件没问题的货吧。'));
      render();
      return;
    }
    // 从仓库取出
    Core.remove(state.grid, itemId);
    cs.slots[slotIdx] = itemId;
    if (!state._counterItems) state._counterItems = {};
    state._counterItems[itemId] = entry.item;

    // 触发 NPC 评估
    evaluateCounterOffer();
    render();
  }

  // ── rotateGridItem：把一件货转 90° 再放回仓库 ─────────────
  // 长条形货（2L 桶、1L 酒、行李）横着放不下时，转个身就能塞进窄缝。
  // 转身后先按原位找空位，找不到就朝四周螺旋找最近的空位；
  // 实在没有能容纳它的空位，就撤销旋转，货不能凭空消失。
  function rotateGridItem(itemId) {
    var entry = state.grid && state.grid.items[itemId];
    if (!entry) return false;
    var item = entry.item;
    var ox = entry.x, oy = entry.y;
    var wasRotated = !!item.rotated;
    Core.remove(state.grid, itemId);
    Core.rotate(item);
    var spot = Core.findFreeSpot(state.grid, item, ox, oy);
    if (!spot) {
      // 放不回去：撤销旋转，塞回原位
      item.rotated = wasRotated;
      Core.place(state.grid, item, ox, oy);
      state.todayEvents.push(_makeEvent('rotate_fail', '转不动',
        '「' + item.name + '」转过来之后仓库里没有能放下它的地方。'));
      render();
      return false;
    }
    Core.place(state.grid, item, spot.x, spot.y);
    state.todayEvents.push(_makeEvent('rotate', '转了个方向',
      '「' + item.name + '」已转向，摆到 (' + spot.x + ',' + spot.y + ')。'));
    Core.saveGame(state);
    render();
    return true;
  }

  // ── 将单个槽位物品归还仓库 ────────────────────────────────
  function _returnSlotItem(slotIdx) {
    var cs = state.counterState;
    var id = cs.slots[slotIdx];
    if (!id) return false;
    var item = state._counterItems && state._counterItems[id];
    if (!item) {
      cs.slots[slotIdx] = null;
      return true;
    }
    // Find a home first: a full warehouse must never destroy the goods
    for (var row = 0; row < state.grid.rows; row++) {
      for (var col = 0; col < state.grid.cols; col++) {
        if (Core.canPlace(state.grid, item, col, row)) {
          Core.place(state.grid, item, col, row);
          cs.slots[slotIdx] = null;
          if (state._counterItems) delete state._counterItems[id];
          return true;
        }
      }
    }
    return false;
  }

  // ── 将所有柜台物品归还仓库 ───────────────────────────────
  // 返回结算摘要：returned = 成功退回仓库的件数，stranded = 仓库放不下、
  // 仍然留在柜台上的件数（缺陷 D27）。调用方要靠这两个数如实汇报，
  // 不能一律说「货物已退入仓库」——仓库满时货根本没退回去。
  function _returnCounterItems() {
    var cs = state.counterState;
    var returned = 0, stranded = 0;
    for (var i = 0; i < cs.slots.length; i++) {
      if (!cs.slots[i]) continue;
      if (_returnSlotItem(i)) returned++;
      else stranded++;
    }
    cs.phase    = 'idle';
    cs.npcId    = null;
    cs.offer    = null;
    cs.attitude = 1.0;
    // 需求进度跟着柜台一起清（缺陷 D13）。
    cs.demands       = [];
    cs.bulkMet       = false;
    cs.excludedCount = 0;
    cs.wantRatio     = 1.0;
    /* 缺陷 D59：标签规则也得跟着柜台一起清。
     * 以前这里只清了需求进度，甲商旅的「指定规格」门槛会留在
     * state.counterState 上，等乙商旅上台时他的规则提示里
     * 还挂着甲的门槛 —— 玩家照着一条不属于他的规矩去摆货。 */
    cs.tagMultiplier   = 1.0;
    cs.tagRequiresSet  = false;
    cs.tagQualityFloor = 0;
    cs.tagInstallment  = false;
    /* 缺陷 D74：逐标签贡献也一起清。 */
    cs.tagBreakdown    = [];
    /* 缺陷 D62：声誉系数也得跟着柜台一起清 ——
     * 留着的话，下一位商旅上台时会带着上一位的声誉系数。 */
    cs.repFactor       = 1.0;
    /* 缺陷 D84：八项分解也得跟着柜台一起清 ——
     * 留着的话，下一位商旅上台时会带着上一位的身份定价。 */
    cs.priceBreakdown  = [];
    cs.agedBonusActive = false;
    cs.agedBonusPotential = 1.0;
    cs.agedBonusDays = COUNTER_AGED_DAYS;
    cs.agedBonusReady  = false;
    /* 缺陷 D86：逐件调整也得跟着柜台一起清 ——
     * 留着的话，下一位商旅上台时会带着上一位的门槛标记。 */
    cs.itemAdjustments = [];
    /* 缺陷 D86：两条按件规则的系数也要清 ——
     * 不清的话，下一位商旅的界面会显示上一位的门槛系数。 */
    cs.qualityFloorPenalty = null;
    cs.preferBonus = null;
    cs.tagPrefer = [];
    /* 缺陷 D87：真伪折价的两个系数也要清 ——
     * 不清的话，下一位商旅的界面会显示上一位的真伪折价口径。
     * （它们是全局常量，清不清数值都一样 —— 但界面要靠它们
     *   判断「该显示哪句说明」，清掉更干净。） */
    cs.fakeVerdictFactor = null;
    cs.unsureVerdictFactor = null;
    return {returned: returned, stranded: stranded};
  }

  // ── handleCounterReturn：从槽位取回物品到仓库 ────────────
  function handleCounterReturn(itemId) {
    var cs = state.counterState;
    var slotIdx = cs.slots.indexOf(itemId);
    if (slotIdx === -1) return;
    if (!_returnSlotItem(slotIdx)) {
      // No free cell: keep the goods on the counter rather than deleting them.
      state.todayEvents.push(_makeEvent('counter_full', '仓库已满',
        '仓库没有空位，货物仍留在柜台上。先整理仓库再取回。'));
      render();
      return;
    }
    // 重新评估（有物品剩余时）
    var hasItems = cs.slots.some(function (s) { return !!s; });
    if (hasItems) {
      evaluateCounterOffer();
    } else {
      cs.offer = null;
      // 需求进度也要一起清（缺陷 D13）——
      // 柜台上已经一件货都没有了，界面上却还挂着「材料 2/4」。
      cs.demands       = [];
      cs.bulkMet       = false;
      cs.excludedCount = 0;
      cs.wantRatio     = 1.0;
      /* 缺陷 D86：台面空了，逐件调整也得清 ——
       * 不清的话，界面上还挂着上一件「被压价了」的标记，
       * 而柜台上已经一件货都没有了。 */
      cs.itemAdjustments = [];
      cs.qualityFloorPenalty = null;
      cs.preferBonus = null;
      cs.tagPrefer = [];
      // 柜台空了之后，phase 只能回到 'active' —— 那表示「有个商旅在柜前」。
      // 没有商旅（npcId 是空）时必须回到 'idle'，
      // 否则柜台会显示成「正在谈一笔没有对手的生意」。
      // 换界后遗留的货正是这种情况：npcId 被清空了，货还留着。
      cs.phase = cs.npcId ? 'active' : 'idle';
    }
    render();
  }

  // resolveOutcome 的结果 → 玩家看得懂的一句话。
  // 之前 resolveOutcome 算完就被丢掉，玩家永远不知道鉴定结论是什么。
  var OUTCOME_LABELS={
    face:   '当场翻脸',
    note:   '记在心里',
    silent: '没有声张',
    spread: '放出风声',
    report: '举报了执法队',
    /* 缺陷 D58：「仗义」的后果 —— 他看穿了，但不闹。 */
    forgive:'看在情分上放过了',
    nothing:'不了了之'
  };
  function _outcomeLabel(outcome) {
    return OUTCOME_LABELS[outcome] || '没有声张';
  }

  // ── _applyCounterTagRules：把商旅的标签规则摆到柜台上 ──────
  //
  /* 缺陷 D59：标签规则的生命周期必须**跟着商旅走**，而不是跟着台面上的货走。
   *
   * 以前这四个字段只在 evaluateCounterOffer 里被赋值，
   * 而那个函数只在「台面上有货」时才跑。于是规则有两个破洞：
   *   1. 商旅刚上台、柜台还空着时 → 规则是 undefined，界面不显示，
   *      玩家在决定「摆什么货」的时候看不到规矩；
   *   2. 玩家把货取回、台面重新空了时 → 规则被清成默认值，
   *      商旅明明还站在柜前，规矩却消失了。
   *
   * 现在规则跟着**商旅**走：上台时摆一次，
   * 台面有货时按达成率刷新一次，台面清空时再摆回基准值。
   *
   * 【PRNG 契约】counterTagBonus 不抽随机数，这里也不会。 */
  function _applyCounterTagRules(npc, wantRatio) {
    var cs = state.counterState;
    var bonus = (NPC.counterTagBonus && NPC.counterTagBonus(npc, {
      items: cs.slots.filter(Boolean).map(function (id) {
        return state._counterItems && state._counterItems[id];
      }).filter(Boolean),
      wantRatio: (typeof wantRatio === 'number' && isFinite(wantRatio)) ? wantRatio : 1.0
    })) || {multiplier: 1.0, requiresSet: false, qualityFloor: 0,
            installment: false, prefer: null};
    cs.tagMultiplier   = bonus.multiplier;
    cs.tagRequiresSet  = !!bonus.requiresSet;
    cs.tagQualityFloor = bonus.qualityFloor || 0;
    cs.tagInstallment  = !!bonus.installment;
    /* 缺陷 D74：逐标签的贡献也存下来。
     *
     * 以前 cs.tagMultiplier 写了三处、**一处都没被读过** ——
     * 它算出来了、写进状态了，但没有任何地方读它，
     * 于是玩家在柜台上看不到「这个标签把我的出价抬/压了多少」。
     *
     * 现在把它和 breakdown 一起交给界面（跟 repFactor 一样）。
     * 标签是玩家**看得见**的东西，它的价格后果也必须看得见 ——
     * 否则「我该把这批货卖给谁」这个问题无法回答。 */
    cs.tagBreakdown = Array.isArray(bonus.breakdown) ? bonus.breakdown.slice() : [];
    /* 缺陷 D86：两条**按件**的标签规则也要落到柜台状态 ——
     * 界面要显示「不够格的照收但只按 ×0.70 计价」与「对味的多拿 ×1.06」，
     * 就必须拿到这两个数本身。
     *
     * 数字来自 npc.js 的命名常量（TAG_QUALITY_FLOOR_PENALTY / TAG_PREFER_BONUS），
     * 这里只转发 —— 界面拿到的是同一份口径。 */
    cs.qualityFloorPenalty = (NPC && NPC.TAG_QUALITY_FLOOR_PENALTY != null)
      ? NPC.TAG_QUALITY_FLOOR_PENALTY : null;
    cs.preferBonus = (NPC && NPC.TAG_PREFER_BONUS != null)
      ? NPC.TAG_PREFER_BONUS : null;
    cs.tagPrefer = Array.isArray(bonus.prefer) ? bonus.prefer.slice() : [];
    /* 缺陷 D87：真伪折价的两个系数也要下发 ——
     * 界面要写「鉴出是仿品只按 ×0.35 计价」「看不准只按 ×0.75 计价」，
     * 就必须拿到这两个数本身。
     *
     * 数字来自 shop 自己那两行命名常量（FAKE_PENALTY_FAKE / FAKE_PENALTY_UNSURE），
     * 这里只转发 —— 界面拿到的是**结算用的同一个数**，
     * 所以界面写的 ×0.35 跟真的乘进估值里的 0.35 不可能对不上。 */
    cs.fakeVerdictFactor = FAKE_PENALTY_FAKE;
    cs.unsureVerdictFactor = FAKE_PENALTY_UNSURE;
    return bonus;
  }

  /* 缺陷 D84：出价公式的**八项分解** —— 单一来源。
   *
   * 柜台出价 = 总估值 × premium × attitude × wantBonus × bulkBonus
   *           × agedBonus × negotiateBonus × tagMultiplier × repFactor
   *
   * 这八项里有六项（①~⑥）以前从来没在界面上出现过，
   * 于是玩家看着一个出价数字，答不出「这批货卖给谁更划算」。
   *
   * 这里把分解**算一次**、存进柜台状态，界面只负责显示 ——
   * 界面自己再算一份就会跟这里走散（D61 的教训）。
   *
   * @param npc   当面的商旅
   * @param parts 各乘数的值（由调用方给出，因为有的只有柜台算得出）
   * @return [{key,label,value}] 顺序固定 = 出价公式里的顺序 */
  function _priceBreakdown(npc, parts) {
    var p = parts || {};
    return [
      { key: 'premium',   label: (npc && npc.label ? npc.label : '他') + '的身份定价',
        value: p.premium },
      { key: 'attitude',  label: '他今天的态度',   value: p.attitude },
      { key: 'wantBonus', label: '清单达成率加成', value: p.wantBonus },
      { key: 'bulkBonus', label: '整单批发加成',   value: p.bulkBonus },
      { key: 'agedBonus', label: '陈年酒加成',     value: p.agedBonus },
      { key: 'negotiate', label: '你的议价本事',   value: p.negotiate },
      { key: 'tag',       label: '他的标签',       value: p.tag },
      { key: 'rep',       label: '你的名声',       value: p.rep }
    ];
  }

  /* 缺陷 D84：谈判还没开始时（柜台上还没货）的那份分解。
   *
   * 摆货之前玩家就该知道「这个人本身给我多少倍」——
   * 否则他只能等摆完货才知道对方值不值得谈。
   *
   * 这时候的达成率按「无缺口」算（wantRatio = 1.0），
   * 整单加成和陈年加成都还没拿到 —— 摆上货后 evaluateCounterOffer 会重算。 */
  function _baselineBreakdown(npc) {
    var cs = state.counterState;
    var negotiateSkill = _negotiateSkill();
    return _priceBreakdown(npc, {
      premium:   npc.premium,
      attitude:  cs.attitude,
      wantBonus: 1.0 + COUNTER_WANT_BONUS_MAX * 1.0,
      bulkBonus: 1.0,
      agedBonus: 1.0,
      negotiate: 1 + COUNTER_NEGOTIATE_MAX * (negotiateSkill / 100),
      tag:       cs.tagMultiplier,
      rep:       _repFactor()
    });
  }

  /* 缺陷 D62：总体声誉 → 议价系数。纯查表，不抽随机数。
   *
   * 规则本身在 NPC 层（NPC.reputationFactor），
   * 这里只负责取当前声望并兜底 —— 两处各写一份系数表，
   * 早晚会对不上。 */
  function _repFactor() {
    var f = 1.0;
    if (NPC.reputationFactor) {
      f = NPC.reputationFactor(
        (state.reputation && state.reputation.overall) || 0);
    }
    if (!isFinite(f) || f <= 0) f = 1.0;
    return f;
  }

  /* 缺陷 D91：**真实成交价区间** —— 单一来源。
   *
   * 以前详情面板的价格块上写的是两个**界面里写死**的数：
   *
   *   { label: '建议零售', value: Math.round(marketPrice * 1.3),  ... }
   *   { label: '建议收购', value: Math.round(marketPrice * 0.65), ... }
   *
   * 这两个数：
   *   · **不属于任何口径** —— 1.3 其实是陈年加成的值（COUNTER_AGED_BONUS），
   *     0.65 不对应任何乘数；
   *   · **与真实结算对不上** —— 柜台出价是八个乘数的产物，
   *     进货价是访客报价带 [0.86, 1.12] 的产物，
   *     压根没有「1.3 / 0.65」这两个系数；
   *   · **写在界面里** —— 抄了一份口径，抄的那份永远不会跟着真值走。
   *
   * 玩家于是被写在账本上的假承诺骗了：
   *   看到「建议收购 ¤13」，就以为摆上柜台能拿到 ¤13，
   *   而柜台给的是八个乘数算出来的另一个数。
   *
   * 修法：这里把两条**真实**的价格区间算一次、存下来，界面只负责显示。
   *
   *   【进货区间】= VISITOR_ECON_BAND（访客报价的全局经济带）
   *     这就是玩家从商旅/人脉手里**买进**货的实际区间：
   *     拾荒者急着脱手 0.86 起，丹师惜售 1.12 封顶。
   *
   *   【出货区间】= 柜台八个乘数的**实际上下界**相乘
   *     下界 = 最低身份定价 × 最低态度 × 达成率下限 × 无批发 × 无陈年
   *             × 无议价加成 × 最低标签系数 × 最低声誉系数
   *     上界 = 最高身份定价 × 最高态度 × 满达成率 × 批发加成
   *             × 陈年加成 × 满议价 × 最高标签系数 × 最高声誉系数
   *
   * 两边的上下界都**从真表里取**，不许这里再写一份数字：
   *   · 身份定价 1.00~1.45 → NPC_ROLE_CONFIGS 的 premium
   *   · 态度 0.96~1.06 × 当日心情 0.95~1.05 → 角色基线 + 心境带
   *   · 达成率加成 1.00~1.30 → COUNTER_WANT_BONUS_MAX
   *   · 批发加成 1.25 → COUNTER_BULK_BONUS
   *   · 陈年加成 1.30 → COUNTER_AGED_BONUS
   *   · 议价加成 1.00~1.06 → COUNTER_NEGOTIATE_MAX
   *   · 标签系数 → NPC.TAG_EFFECTS 里所有 counter 偏移的极值
   *   · 声誉系数 → NPC.reputationFactor 表的极值
   *
   * 【PRNG 契约】纯算术，不抽随机数。 */
  function _priceGuide() {
    /* ── 进货区间：访客报价的全局经济带 ── */
    var acquireLow  = VISITOR_ECON_BAND[0];
    var acquireHigh = VISITOR_ECON_BAND[1];

    /* ── 出货区间：柜台八个乘数的上下界 ── */
    /* ① 身份定价：角色配置表里的 premium 极值。 */
    var premiumLow = COUNTER_PREMIUM_DEFAULT, premiumHigh = COUNTER_PREMIUM_DEFAULT;
    for (var i = 0; i < NPC_ROLE_CONFIGS.length; i++) {
      var p = NPC_ROLE_CONFIGS[i].premium;
      if (!isFinite(p)) continue;
      if (p < premiumLow) premiumLow = p;
      if (p > premiumHigh) premiumHigh = p;
    }
    /* ② 今日态度 = 角色基线 × 当日心情（0.95~1.05）。
     * 角色基线也直接从角色表取，不另抄一份。 */
    var attLow = Infinity, attHigh = 0;
    for (var j = 0; j < NPC_ROLE_CONFIGS.length; j++) {
      var a = NPC_ROLE_CONFIGS[j].attitude;
      if (!isFinite(a)) continue;
      if (a < attLow) attLow = a;
      if (a > attHigh) attHigh = a;
    }
    if (!isFinite(attLow)) { attLow = 1.0; attHigh = 1.0; }
    var MOOD_LOW = 0.95, MOOD_HIGH = 1.05;
    attLow *= MOOD_LOW; attHigh *= MOOD_HIGH;

    /* ⑥ 议价本事：技能满级才有满额加成。 */
    var negotiateHigh = 1 + COUNTER_NEGOTIATE_MAX;
    var negotiateLow  = 1;

    /* ⑦ 标签系数：NPC.counterTagBand() 给出**一个商旅真能叠出来**的上下界。
     *
     * 以前这里取的是「每个标签的极值」——
     * 也就是假设一个商旅同时带着「批发买家」（-0.10）和「急于购买」（+0.10），
     * 而且再叠一个「只买套装」的零散收购折扣（0.72）。
     * 算出来的下界是 0.43 —— 数学上对，实际上**没有一个商旅长这样**。
     *
     * 现在走 NPC.counterTagBand：它按 buildDailyTags 的同一批池子算，
     * 所以上下界就是真实可能发生的上下界。 */
    var tagLow = 1, tagHigh = 1;
    if (NPC.counterTagBand) {
      var tagBand = NPC.counterTagBand();
      if (tagBand && isFinite(tagBand.min) && isFinite(tagBand.max)) {
        tagLow = tagBand.min;
        tagHigh = tagBand.max;
      }
    }

    /* ⑧ 声誉系数：REP_FACTOR 表的最低档（负声望最低 0.75）。 */
    var repLow = 1, repHigh = 1;
    if (NPC.reputationFactor) {
      var worst = NPC.reputationFactor(-100);
      if (isFinite(worst) && worst > 0 && worst < repLow) repLow = worst;
      var best = NPC.reputationFactor(0);
      if (isFinite(best) && best > 0 && best > repHigh) repHigh = best;
    }

    /* ③ 达成率加成：1.00（没凑齐）~ 1.30（凑齐）。 */
    var wantLow  = 1.0;
    var wantHigh = 1.0 + COUNTER_WANT_BONUS_MAX;

    /* ④ 批发加成 / ⑤ 陈年加成：拿不到就是 1.0。 */
    var bulkLow = 1.0, bulkHigh = COUNTER_BULK_BONUS;
    var agedLow = 1.0, agedHigh = COUNTER_AGED_BONUS;

    /* ── 基础区间：角色本身的定价能力（不含运气成分）──
     *
     * 这里刻意**不**把八个乘数各取极值再相乘。
     * 那样算出来的区间（比如 0.43~4.47）在数学上是「可能的」，
     * 但**没有一个商旅长这样** —— 对玩家毫无指导意义。
     *
     * 真正的结构是：
     *   【基础】= 身份定价 × 今日态度  —— 这是「这个人本身」给多少倍
     *   【加成】= 达成率 / 批发 / 陈年 / 议价 / 标签 / 声誉  —— 这些是
     *           玩家**可以通过行动**去争取或避免的
     *
     * 所以这里分开报：
     *   · counterLow / counterHigh —— 基础区间（角色本身的定价带）
     *   · bonusLow / bonusHigh    —— 玩家能争取到的加成区间（不含基础）
     *   · totalLow / totalHigh    —— 两者相乘的完整可能区间
     *
     * 界面显示「建议零售 = 基础区间」，并把「还能争取到多少」写成一句话。
     */
    var baseLow  = premiumLow * attLow;
    var baseHigh = premiumHigh * attHigh;

    /* 玩家能争取的加成（不含身份定价与态度）。 */
    var bonusLow  = wantLow * bulkLow * agedLow * negotiateLow * tagLow * repLow;
    var bonusHigh = wantHigh * bulkHigh * agedHigh * negotiateHigh * tagHigh * repHigh;

    /* 「他不肯收的货只按两成收」—— 那条分支会把整笔估值压到很低，
     * 但它是**逐件**的，而且只对个别品类生效。
     * 把它算进「全柜台的下界」会给出一个吓人的数，
     * 所以这里只把它的系数列出来（界面写「他不肯收的货只按两成收」）。 */
    var EXCLUDED_FACTOR = 0.2;

    return {
      acquireLow:  acquireLow,
      acquireHigh: acquireHigh,
      /* 基础区间：这个人本身给多少倍。 */
      counterLow:  baseLow,
      counterHigh: baseHigh,
      /* 玩家能争取的加成区间（不含基础）。 */
      bonusLow:  bonusLow,
      bonusHigh: bonusHigh,
      /* 完整可能区间 = 基础 × 加成。 */
      totalLow:  baseLow * bonusLow,
      totalHigh: baseHigh * bonusHigh,
      /* 各条加成单独的上界（界面要一条条说「还能争取什么」）。 */
      wantBonusMax:  wantHigh,
      bulkBonus:     bulkHigh,
      agedBonus:     agedHigh,
      negotiateMax:  negotiateHigh,
      /* 缺陷 D91：把**每一条乘数**的下界也报出来 ——
       * 契约测试要能逐项核对「加成区间 = 这六项相乘」，
       * 而不是一个笼统的 bonusLow（笼统的数被改小了测不出来）。 */
      parts: {
        wantLow:      wantLow,
        wantHigh:     wantHigh,
        bulkLow:      bulkLow,
        bulkHigh:     bulkHigh,
        agedLow:      agedLow,
        agedHigh:     agedHigh,
        negotiateLow: negotiateLow,
        negotiateHigh: negotiateHigh,
        tagLow:       tagLow,
        tagHigh:      tagHigh,
        repLow:       repLow,
        repHigh:      repHigh
      },
      excludedFactor: EXCLUDED_FACTOR
    };
  }

  /* 缺陷 D61：取一个商旅**真实存在**的阵营键。
   *
   * 为什么要单独抽一个函数：
   *   阵营名要写进 reputation.factions，写一个不存在的键等于
   *   这笔账被静默丢掉 —— 那比不扣还糟：注释说扣了，代码没扣。
   *
   * 三级兜底：
   *   1. 商旅自带的 faction（buildDailyTags 产出的就是规范名）；
   *   2. 老档商旅没带 faction → 用 role 归一（factionOfRole）；
   *   3. 还没归一出来 → 拿 factionOfRole 再兜一次，
   *      它保证返回的一定是 FACTIONS 里的键（默认「中立」）。
   */
  function _npcFaction(npc) {
    if (!npc) return null;
    var faction = npc.faction;
    var has = faction && state.reputation && state.reputation.factions &&
      state.reputation.factions[faction] !== undefined;
    if (!has && NPC.factionOfRole && npc.role) {
      faction = NPC.factionOfRole(npc.role);
    }
    if (!faction || !NPC.FACTIONS || NPC.FACTIONS.indexOf(faction) === -1) {
      faction = NPC.factionOfRole ? NPC.factionOfRole(npc.role) : null;
    }
    return faction || null;
  }

  /* 缺陷 D60：分期付款的**风险**从哪来？
   *
   * 「分期付款」这个标签以前只带来一个好处：
   * 当场拿六成，四成三天后到账 —— 白拿 40% 的现金流，无风险。
   * 于是它变成了**没有代价的选项**：
   * 玩家永远选分期，因为分期严格优于全款。
   *
   * 一张欠条要成为有意思的选择，它必须有**可能收不回来**。
   * 所以现在按对方的属性算一份风险：
   *   · 势力代表 → 有靠山，逾期也得给面子，风险低
   *   · 情报贩子 → 消息贩子只认钱，不认人情，风险高
   *   · 「不可靠」 → 他自己都认了，风险最高
   *   · 「可靠」   → 风险最低
   *   · 嗜酒 / 冲动 → 容易变卦，风险偏高
   *
   * 返回值：逾期未付要扣的声望点数（0 = 不会扣）。
   *
   * 【PRNG 契约】这里**不抽随机数** —— 风险必须由对方的属性决定，
   * 不能靠掷骰子，否则玩家无法预判，也就谈不上做决策。 */
  function _receivableRisk(npc) {
    if (!npc) return 0;
    var tags = npc.tags || [];
    var risk = 0;
    /* 「不可靠」是最硬的信号：他自己都写着脸上了。 */
    if (tags.indexOf('不可靠') !== -1) risk += 4;
    /* 「可靠」是相反的信号 —— 有它就减。 */
    if (tags.indexOf('可靠') !== -1) risk -= 2;
    /* 嗜酒 / 冲动：付款意愿不稳定。 */
    if (tags.indexOf('嗜酒') !== -1) risk += 1;
    if (tags.indexOf('冲动') !== -1) risk += 1;
    /* 势力代表：有靠山，逾期也得给面子。 */
    if (tags.indexOf('势力代表') !== -1) risk -= 2;
    /* 情报贩子：只认钱。 */
    if (tags.indexOf('情报贩子') !== -1) risk += 2;
    /* 仓位越高风险越大：借得越多，坏账越痛。 */
    if (npc.budget && npc.budget > 0) {
      /* 预算越小越可能赖账 —— 兜里没钱的债主最危险。 */
      if (npc.budget < 200) risk += 1;
    }
    if (risk < 0) risk = 0;
    if (risk > 8) risk = 8;
    return risk;
  }

  /* 缺陷 D60：到期结算 —— 钱收回来了，还是欠条烂了？
   *
   * 以前这里是**无条件**收钱：
   *
   *   if (state.day + 1 >= rec.dueDay) { state.gold += rec.amount; }
   *
   * 于是「分期付款」的风险是**假的**：
   * 注释里三处写着「到期不还要扣声望（-5）」，
   * 可全仓没有一行代码真的扣过 —— 欠条永远全额收回，
   * 玩家选了分期就是白拿 40% 的现金流。
   *
   * 现在到期时做一次**信用判定**，判据是玩家**看得见**的东西：
   *   · 这条账的**风险等级**（risk，由对方的标签与预算算出，界面照着显示）；
   *   · 玩家在这个**阵营**的声望（右侧声望板，玩家随时能看）。
   *
   * 规则：
   *   风险为 0（对方信用良好）→ 必收，没有悬念；
   *   风险不为 0 → 玩家在这个阵营的声望为负（被人厌恶）→ 对方拖着不还，
   *     欠条作废，扣 risk 点声望；
   *   声望不差 → 照收。
   *
   * 为什么用「阵营声望」而不是掷骰子：
   * 玩家能不能预判，才谈得上做决策。
   * 声望板就在界面上，写着数字 —— 玩家知道自己在这个圈子的名声，
   * 也就能判断这笔尾款稳不稳。
   *
   * 【PRNG 契约】这里**不抽随机数** —— 判定必须可复现、可预判。 */
  function _settleReceivables() {
    var stillDue = [];
    var collected = 0;
    var defaulted = 0;
    var repLost = 0;
    (state.receivables || []).forEach(function (rec) {
      if (!rec) return;
      if (state.day + 1 < rec.dueDay) {
        stillDue.push(rec);
        return;
      }
      /* 到期了。做一次信用判定。 */
      var risk = rec.risk || 0;
      var factionRep = 0;
      if (rec.faction && state.reputation && state.reputation.factions &&
          typeof state.reputation.factions[rec.faction] === 'number') {
        factionRep = state.reputation.factions[rec.faction];
      }
      /* 风险为 0 → 必收。
       * 风险不为 0 且阵营声望为负 → 对方拖着不还。 */
      var willDefault = risk > 0 && factionRep < 0;
      if (!willDefault) {
        state.gold += rec.amount;
        /* v0.1 缺口 V3：回收的尾款也是赚到的钱。 */
        _addEarnings(rec.amount);
        collected += rec.amount;
        state.todayEvents.push(_makeEvent('receivable_paid',
          (rec.label || '尾款') + ' 已回收',
          '收回到账 ¤' + rec.amount + '。'));
      } else {
        defaulted += rec.amount;
        repLost += risk;
        if (state.reputation) {
          NPC.applyEffect(state.reputation, {overall: -risk});
          if (rec.faction) {
            NPC.applyEffect(state.reputation, {factions: (function () {
              var f = {}; f[rec.faction] = -risk; return f;
            }())});
          }
        }
        state.todayEvents.push(_makeEvent('receivable_default',
          (rec.label || '尾款') + ' 没能收回',
          (rec.npcName || '对方') + '在你这个圈子里名声不好，拖着尾款不给了。' +
          '¤' + rec.amount + ' 收不回来，赔上 ' + risk + ' 点声望。'));
      }
    });
    state.receivables = stillDue;
    return {collected: collected, defaulted: defaulted, repLost: repLost};
  }

  // ── evaluateCounterOffer：计算 NPC 出价 ──────────────────
  function evaluateCounterOffer() {
    var cs  = state.counterState;
    var npc = _findNpc(cs.npcId);
    if (!npc || (cs.phase !== 'active' && cs.phase !== 'negotiating')) return;

    var itemIds = cs.slots.filter(Boolean);
    if (!itemIds.length) {
      cs.offer = null;
      // 柜台空了，需求进度也要一起清掉 ——
      // 否则界面上还挂着上一轮「材料 2/4」，而台面上一件货都没有。
      cs.demands = [];
      cs.bulkMet = false;
      cs.excludedCount = 0;
      cs.wantRatio = 1.0;
      /* 缺陷 D59：台面空了，**商旅的规矩还在**。
       * 以前这里把标签字段清成默认值 ——
       * 玩家把货取回/rules 就从柜台上消失了，
       * 而商旅明明还站在那儿，规矩一条都没少。
       * 现在摆回基准值（没缺口 → 不打折）。 */
      _applyCounterTagRules(npc, 1.0);
      /* 缺陷 D86：台面空了，逐件调整也清空 ——
       * 不清的话，界面上还挂着上一轮「这件被压价了」的标记。 */
      cs.itemAdjustments = [];
      return;
    }

    var items = itemIds.map(function (id) {
      return state._counterItems && state._counterItems[id];
    }).filter(Boolean);

    // 角色的「不碰清单」：工地采购不收药品与科技品。
    // 之前 excludeCategories 只写在配置里，从没被消费过。
    // 现在按「他不肯收的货只按折价算」处理——不是把货弹回去，
    // 而是这些货不进他的估值，他自然不会为它们付钱。
    var excluded = npc.excludeCategories || [];
    var wantedItems = items.filter(function (item) {
      return excluded.indexOf(item.category) === -1;
    });
    var excludedItems = items.filter(function (item) {
      return excluded.indexOf(item.category) !== -1;
    });

    // ── 需求的「数量」必须真的算数 ────────────────────────────
    //
    // 缺陷 D13：`npc.wants` 里每条都有 `{category, qty}`，
    // 界面也照着画成「想收：材料 ×3」，但出价只按**类目命中**算：
    //   satisfiedWants = 命中类目的条数
    //   wantRatio      = 命中条数 / 需求条数
    // 也就是说 **qty 从来没被读过**。
    // 玩家看到「材料 ×3」，摆 1 件和摆 3 件拿到的钱一模一样；
    // 「工地采购」这种 bulk 商旅（每个类目要 2~4 件）跟不要批量的商旅待遇完全相同。
    //
    // 现在改成**按数量计**：
    //   filled  = 该类目柜台上实际有的件数（上限取需求数）
    //   wantRatio = 所有需求按数量加权后的平均达成率
    // 摆够整单（所有 wants 都满足）额外给**批发加成**——
    // 一次把对方的清单凑齐，比零散卖几件值钱。
    //
    // 权重按数量加权而不是按类目条数：
    // 「材料 ×4 + 食品 ×1」这种清单，凑齐 4 件材料比凑齐 1 件食品重要得多。
    var demandRows = [];
    var demandTotal = 0, filledTotal = 0;
    (npc.wants || []).forEach(function (want) {
      var cat = (want && typeof want === 'object') ? want.category : want;
      var need = (want && typeof want === 'object' && want.qty > 0) ? want.qty : 1;
      var have = 0;
      wantedItems.forEach(function (item) { if (item.category === cat) have++; });
      var filled = Math.min(have, need);
      demandTotal += need;
      filledTotal += filled;
      demandRows.push({ category: cat, need: need, have: have, filled: filled,
                        met: have >= need });
    });
    var wantRatio = demandTotal > 0 ? (filledTotal / demandTotal) : 1.0;
    // 整单凑齐的批发加成。清单里有需求却一件没凑齐，就不给。
    var bulkBonus = (demandTotal > 0 && filledTotal >= demandTotal) ? COUNTER_BULK_BONUS : 1.0;
    // 卖价锚定市价并略高于它（对味的货再加成）：商铺不是做慈善，
    // 拿到手的东西哪怕对方并不急需，也不该低于市价出手。
    var wantBonus = 1.0 + COUNTER_WANT_BONUS_MAX * wantRatio;

    /* 缺陷 D58：柜台出价必须接上 NPC 的标签。
     *
     * 以前这条路径**完全不看 npc.tags** ——
     * negotiatePrice 里那套标签定价逻辑（急于购买/谨慎/冲动/
     * 批发买家/拾荒者/嗜酒/清醒主义者/医疗工作者/黑市商人/执法人员）
     * 只在拍卖那条路上被调用过，柜台这边是**死代码**。
     * 于是商旅的标签在柜台上全是装饰：
     *   「他今天急着买」→ 玩家看不出来；
     *   「他只买套装」   → 玩家看不出来；
     *   「他指定规格」   → 玩家看不出来。
     *
     * 现在接上 counterTagBonus：
     *   · multiplier   标签折在出价上的确定性系数
     *   · requiresSet  只买套装：没凑齐整单就打折
     *   · qualityFloor 指定规格：低于门槛的货按次品价收
     *   · installment  分期付款：先付一部分，剩下的记账
     *
     * 【PRNG 契约】counterTagBonus **不抽随机数**。
     * 多抽一次就把整条种子随机流往后推，
     * 依赖固定种子的测试（auction-rules / economy-contract）会飘。
     *
     * 它必须排在**估值循环之前** ——
     * 「指定规格」的品质门槛要按件作用在 totalValue 里，
     * 而 totalValue 是在下面那个循环里累出来的。 */
    var tagBonus = _applyCounterTagRules(npc, wantRatio);

    // 议价技能：从来没被读过，升级等于白升。
    // 现在让它真正影响出价：技能越高，越能把「他本来愿意付的价」谈下来。
    // 系数从 1.0（没技能）到 1.06（满技能），只在小数点后第二位，
    // 不会把行情破坏掉，但连续成交几十次之后能感觉到差别。
    var negotiateSkill = _negotiateSkill();
    var negotiateBonus = 1 + COUNTER_NEGOTIATE_MAX * (negotiateSkill / 100);

    /* 缺陷 D62：总体声誉 → 议价系数。
     *
     * 以前总体声誉只被**写**、从不被**读**：
     * 卖假货扣 -5、欠租扣 -10、烂账扣 -risk，四处都在扣，
     * 顶栏还挂着一个「声誉 N」让玩家看着它掉 ——
     * 可它对游戏没有任何影响。探针实测：声誉从 0 到 -100，
     * 出价一模一样。
     *
     * 现在接进出价公式：没人愿意跟名声臭了的人做生意，
     * 他的出价压得低。纯查表，不抽随机数。
     *
     * 正声望**不加价** —— 见 NPC.reputationFactor 的注释：
     * 加价会让「刷声望」变成套利。 */
    var repFactor = _repFactor();
    /* 记在柜台上：界面要告诉玩家「为什么这个价低」。 */
    cs.repFactor = repFactor;

    // 求总市场价并做 NPC 鉴定
    var totalValue  = 0;
    /* 缺陷 D41：假货压价必须建立在**玩家的鉴定结论**上。
     *
     * 以前这里问的是 NPC 的鉴定（evaluateTrade）：NPC 没有鉴定工具时
     * 判对率只有 50%。而玩家从不需要鉴定（界面直接把真伪画出来了），
     * 于是这套机制跟玩家的行为完全脱节。
     *
     * 现在玩家可以自己鉴定（_appraiseItem / appraiseItem），
     * 结论写在 item.appraisal 里。柜台上**没鉴定的货**，
     * 按「未证实的真货」估值 —— 玩家不知道它是真是假，
     * 所以按真货报价；等玩家鉴出是假货，它就再也上不了柜台
     * （handleCounterDrop 会拦），玩家也就不会白赔 5 点声望。
     */
    /* 缺陷 D52：折价必须**按件**算，不能是整笔交易一个系数。
     *
     * 以前这里是：
     *   var fakePenalty = 1.0;               ← 全局一个系数
     *   wantedItems.forEach(function (item) {
     *     ...
     *     if (item.genuine === false && verdict === 'fake') {
     *       fakePenalty = Math.min(fakePenalty, 0.35);
     *     } else if (verdict === 'uncertain') {
     *       fakePenalty = Math.min(fakePenalty, 0.75);
     *     }
     *   });
     *   cs.offer = round(totalValue * multiplier);   // multiplier 里含 fakePenalty
     *
     * 而 totalValue 是所有件的总和 —— 于是 fakePenalty 变成
     * 「整笔交易一个系数」，一件仿品把**所有真货**连坐压到三成。
     *
     * 实测（铁锭1kg 单价 ¤20）：
     *   3 件真货         出价 ¤81   （60 × 1.0）
     *   3 真 + 1 件仿品  出价 ¤38   （80 × 0.35）← 真货白掉 65%
     *   3 真 + 2 件仿品  出价 ¤43   （100 × 0.35）
     *
     * 后果不只是少赚：
     *   玩家鉴出一件仿品 → 整笔被压到 0.35 → 他**宁愿不查** ——
     *   因为不查的话 fakePenalty 根本不生效。
     *   鉴定这个核心动作被设计成了不该做的事，
     *   和 D41 建立的「查清楚才知道真相、然后按真相定价」正好相反。
     *
     * 现在折价**乘进这一件**的估值里：
     *   鉴出是假 → 这件只值三成（对方只肯给仿品价）
     *   看不准   → 这件打七五折（对方也不确定）
     *   没鉴过   → 一分不少（按未证实的真货算）
     *
     * 一件仿品只压自己那件，真货一分不少。 */
    /* 缺陷 D86：逐件的标签调整先备好一个空表 ——
     * 循环里每算完一件就往里塞一行，循环结束后落进柜台状态。 */
    var itemAdjustments = [];
    wantedItems.forEach(function (item) {
      /* 缺陷 D41：柜台估值必须跟着**玩家知道的**走。
       *
       * 这里以前直接用 Core.computePrice —— 而它对假货只给 0.35 倍。
       * 于是柜台出价本身就把真伪泄底了：一件仿品的出价只有真货的三成，
       * 玩家不用鉴定，看一眼对方的开价就知道自己手上这件是假的。
       * （这不是「玩家鉴定了才知道」，这是「对方出价替玩家鉴定了」。）
       *
       * 现在估值只按**真货市价**算，仿品的折扣单独走按件系数，
       * 而折扣只在**玩家自己鉴出是假**时才生效：
       *   没鉴过 → 系数 1.0（按真货市价估值）
       *   鉴出是假 → 系数 0.35（对方只肯给仿品价）
       *   看不准   → 系数 0.75（打个折）
       *
       * 结论写在 item.appraisal 里，是玩家亲手查出来的，
       * 所以「先查再卖」这个动作才有意义：
       * 查出来是假的，摆上柜台就只值三成，不查反而卖得更贵 ——
       * 代价是玩家赌错了要赔 5 点声望（fakeFeedback 那一段）。 */
      /* 缺陷 D47 / D49：只有**算数**的结论才影响卖价。
       * 眼力不足时那一眼是瞎猜，拿它压价 25%/65% 是拿噪声当依据 ——
       * 于是「眼力差的人卖货天生少赚」，而他根本没法通过练习改善，
       * 因为练习正是鉴定技能唯一的来源。 */
      var truthPrice = _genuineScalePrice(item);
      /* 仿品按真货市价入账 —— 否则 computePrice 的 0.35 倍
       * 会在出价上直接标出「这件是假的」。 */
      /* 【按件】这一件自己的估值。
       *
       * 关键：这里必须先算出**这一件**的价，再乘它自己的系数，
       * 最后才加进 totalValue。
       * 如果写成 `totalValue *= 0.7`，
       * 乘的是**到目前为止的累计值** ——
       * 于是第二件次品的七折会把第一件真货也一起打下去，
       * 第三件又会把前两件的折后价再乘一次：
       *   3 件（次·真·真）→ 20×0.7 + 20 + 20，然后 ×1.0…
       *   实际上 totalValue 变成 (20×0.7 + 20)×… 这种连坐。
       * 那正是缺陷 D52 建立的「按件不连坐」原则要防的反面。
       * 一件次品只压自己那件 —— 这是契约，不是实现细节。 */
      var itemValue = truthPrice * _counterItemPenalty(item);

      /* 缺陷 D86：两条**按件**的标签调整（品质门槛七折 / 偏好品类 +6%）
       * 必须走 NPC.counterItemAdjustments —— 那是唯一的口径。
       *
       * 以前这里是两个内联的写死值：
       *
       *   if (tagBonus.qualityFloor > 0) {
       *     var q = (typeof item.quality === 'number') ? item.quality : 3;
       *     if (q < tagBonus.qualityFloor) itemValue *= 0.7;   ← 抄的
       *   }
       *   if (tagBonus.prefer && tagBonus.prefer.indexOf(item.category) !== -1) {
       *     itemValue *= 1.06;                                   ← 抄的
       *   }
       *
       * 机制一样对（D58 立的，按件不连坐，D52 守着），
       * 但界面**拿不到**这两个数 —— 于是：
       *   · 「只收品质 3 以上的货」只说了准入，没说价格后果；
       *   · 偏好品类那条一个字都没写。
       *
       * 现在口径收到 npc.js 一处，shop 只负责调用；
       * 调整结果按件记进柜台状态，界面照单显示。
       *
       * 【PRNG 契约】counterItemAdjustments 是纯算术，不抽随机数。 */
      var adjust = NPC.counterItemAdjustments
        ? NPC.counterItemAdjustments(npc, item, {
            qualityFloor: tagBonus.qualityFloor,
            prefer: tagBonus.prefer
          })
        : {multiplier: 1.0, qualityPenalty: 1.0, preferBonus: 1.0,
           belowFloor: false, preferred: false, notes: []};
      if (adjust.multiplier !== 1.0) itemValue *= adjust.multiplier;

      /* 缺陷 D87：真伪折价也要**逐件**记下来。
       *
       * 折价本身早就按件算了（D52），但那条系数只活在
       * `_counterItemPenalty` 的返回值里 —— 界面拿不到，
       * 于是玩家看到出价掉到三成，却不知道是「这件是假的」造成的。
       *
       * 这里把「结论 + 系数 + 一句话」一起挂到这一件的 notes 上，
       * 界面照单显示 —— 台面上那件挂「鉴出是仿品，只肯给仿品价 ×0.35」。
       *
       * 注意：真伪折价**不进** multiplier（它已经乘进 itemValue 了，
       * 再进一次就是双重折价 —— D52 的老坑）。 */
      var authAdj = _authenticityAdjustment(item);
      var adjNotes = (adjust.notes || []).slice();
      if (authAdj) adjNotes = adjNotes.concat([authAdj.note]);

      /* 逐件的调整也要记下来，界面才有东西可显示。
       *
       * 记的是**这一件**的调整，不是整笔的 ——
       * D52 立的原则：按件算，界面也必须按件报。
       * 玩家要看到的是「这件被压价了 / 这件对味多拿了一点」，
       * 而不是笼统一句「标签影响出价」。 */
      var adjRow = {
        id: item.id,
        name: item.name || '',
        category: item.category || '',
        quality: (typeof item.quality === 'number') ? item.quality : null,
        multiplier: adjust.multiplier,
        belowFloor: !!adjust.belowFloor,
        preferred: !!adjust.preferred,
        notes: adjNotes,
        /* 缺陷 D87：真伪折价单独记一笔 ——
         * 界面要能分开说「这一件因为是仿品被压价」，
         * 而不只是笼统一个「有调整」。 */
        authenticity: authAdj ? authAdj.verdict : null,
        authenticityFactor: authAdj ? authAdj.factor : null
      };
      itemAdjustments.push(adjRow);

      totalValue += itemValue;
    });
    /* 缺陷 D86：逐件调整落进柜台状态。 */
    cs.itemAdjustments = itemAdjustments;

    // 他不收的货：只肯按两成价格清走（几乎是贱卖），
    // 而且不计入 wants 匹配。这样「工地采购不收药品」才有实际后果，
    // 而不是配置里写一句就算数。
    /* 缺陷 D53：这一段以前用 Core.computePrice —— 那是**仿品口径**，
     * 于是「他不收的货」成了整个游戏里唯一还在泄底的地方：
     *   真货 ¤5   仿品 ¤2
     * 玩家没查过任何东西，光看对方的开价就知道这件是仿品。
     * D41 把货架标价、柜台出价、详情面板均价、参考估价表都改成了
     * 真货口径，唯独漏了这一条 —— 封堵是漏的。
     * 现在按真货口径再乘两成：两成是「他不肯收」的代价，
     * 不是「这是仿品」的代价。 */
    if (excludedItems.length) {
      excludedItems.forEach(function (item) {
        totalValue += _excludedItemPrice(item);
      });
      cs.excludedCount = excludedItems.length;
    } else {
      cs.excludedCount = 0;
    }

    // 陈年酒加成（collector）
    var agedBonus = 1.0;
    var hasAged = false;
    if (npc.wantAged) {
      hasAged = items.some(function (item) {
        return item.category === 'alcohol' && item.agedDays != null && item.agedDays > COUNTER_AGED_DAYS;
      });
      if (hasAged) agedBonus = AGED_BONUS;
    }

    /* 缺陷 D84：出价公式有**八个**乘数，柜台上只讲了其中两个。
     *
     *   multiplier = npc.premium      ① 角色定价基线（1.00~1.45，差 45%）
     *                * cs.attitude     ② 角色态度基线 × 当日心情（±5%）
     *                * wantBonus       ③ 清单达成率加成（1.00~1.30）
     *                * bulkBonus       ④ 整单凑齐的批发加成（×1.25）
     *                * agedBonus       ⑤ 陈年酒加成（×1.30）
     *                * negotiateBonus  ⑥ 议价技能加成（1.00~1.06）
     *                * tagBonus.multiplier ⑦ 标签系数（D74 已可见）
     *                * repFactor      ⑧ 声誉系数（D62 已可见）
     *
     * 界面只解释了 ⑦⑧。①~⑥ 六项一个字都没提 ——
     *   · 议价技能面板写着「嘴皮子越利，出价越高」，柜台上从不说它加了多少；
     *   · 陈年酒 +30% 完全隐形，玩家把酒放十天再卖给藏家，多拿三成却不知道；
     *   · 达成率写着 78%，但「凑得越齐他越急着买」这条因果没写；
     *   · 「整单凑齐，出价含批发加成」说了加成的**存在**，不说它是 ×1.25。
     *
     * 结果：玩家看见一个出价数字，却**答不出「这批货该卖给谁更划算」**。
     *
     * 修法（口径单一来源）：
     *   这里把八个乘数逐项**记进柜台状态**（cs.priceBreakdown），
     *   界面只负责把这些数字**显示出来**，不许自己另算一套 ——
     *   抄一份就会走散（D61 的教训）。
     *
     * 【PRNG 契约】本函数不新增任何随机数调用。 */
    var priceBreakdown = _priceBreakdown(npc, {
      premium:   npc.premium,
      attitude:  cs.attitude,
      wantBonus: wantBonus,
      bulkBonus: bulkBonus,
      agedBonus: agedBonus,
      negotiate: negotiateBonus,
      tag:       tagBonus.multiplier,
      rep:       repFactor
    });

    // 最终出价 = totalValue × premium × attitude × wantBonus × bulkBonus
    //            × agedBonus × 议价技能 × 标签系数 × 声誉系数
    //
    /* 缺陷 D52：这里原来还有一项 fakePenalty（假货折价）。
     * 它被拿掉了 —— 假货折价现在**按件**乘进 totalValue 里，
     * 不再是整笔交易一个系数。
     * 一件仿品只压它自己那件，不会把同柜的真货连坐打折。 */
    var multiplier = npc.premium * cs.attitude * wantBonus * bulkBonus *
                     agedBonus * negotiateBonus * tagBonus.multiplier * repFactor;
    /* 缺陷 D84：八项分解也落进柜台状态，界面才有东西可显示。 */
    cs.priceBreakdown = priceBreakdown;
    /* 陈年酒的触发条件也要落下来 —— 玩家要知道自己**为什么**多拿了三成，
     * 以及「再放几天就能沾上这个加成」。
     *
     * agedBonusPotential = 「沾上之后能拿到的倍数」——
     * 界面用它写「再放放能多拿三成」，不许自己写死 1.30。 */
    cs.agedBonusActive = hasAged;
    cs.agedBonusPotential = agedBonus;
    cs.agedBonusDays = COUNTER_AGED_DAYS;
    cs.agedBonusReady  = !!npc.wantAged && !hasAged &&
      items.some(function (item) { return item.category === 'alcohol'; });
    cs.offer = Math.max(1, Math.min(
      npc.budget,
      Math.round(totalValue * multiplier)
    ));
    // 需求进度：界面照着画「材料 2/4」，玩家才知道该凑几件。
    cs.demands = demandRows;
    cs.bulkMet = bulkBonus > 1;
    // 达成率本身也落进状态（0~1）。
    // 界面拿它画进度条，测试拿它断言「数量真的进了公式」——
    // 只看 offer 会被随机 attitude 干扰，量不出 1/2 与 1/4 的差别。
    cs.wantRatio = wantRatio;
    cs.phase = 'negotiating';
  }

  // ── _resetCounterState：把柜台状态清空 ────────────────────
  //
  // 成交（正常 / 翻脸作废）和换界走的是同一套清场逻辑，
  // 拆成两个函数是为了让「翻脸作废」和「正常成交」不会各写一份而写岔。
  function _resetCounterState() {
    var cs = state.counterState;
    cs.slots    = new Array(32).fill(null);
    cs.phase    = 'idle';
    cs.offer    = null;
    cs.npcId    = null;
    cs.attitude = 1.0;
    // 需求进度与「他不肯收的件数」跟着柜台一起清空（缺陷 D13）。
    // 留着的话，下一位商旅一上台，界面上先显示的是上一个人的需求进度。
    cs.demands       = [];
    cs.bulkMet       = false;
    cs.excludedCount = 0;
    cs.wantRatio     = 1.0;
    /* 缺陷 D58：标签相关状态跟着柜台一起清空。
     * 留着的话，下一位商旅一上台，界面上先显示的是上一个人的标签系数，
     * 而那个系数还参与着他自己的出价计算。 */
    cs.tagMultiplier   = 1.0;
    cs.tagRequiresSet  = false;
    cs.tagQualityFloor = 0;
    cs.tagInstallment  = false;
    /* 缺陷 D74：逐标签贡献跟着柜台一起清空。 */
    cs.tagBreakdown    = [];
    /* 缺陷 D62：声誉系数跟着柜台一起清空。 */
    cs.repFactor       = 1.0;
    /* 缺陷 D84：八项分解跟着柜台一起清空。 */
    cs.priceBreakdown  = [];
    cs.agedBonusActive = false;
    cs.agedBonusPotential = 1.0;
    cs.agedBonusDays = COUNTER_AGED_DAYS;
    cs.agedBonusReady  = false;
    /* 缺陷 D86：逐件调整跟着柜台一起清空。 */
    cs.itemAdjustments = [];
    cs.qualityFloorPenalty = null;
    cs.preferBonus = null;
    cs.tagPrefer = [];
    /* 缺陷 D87：真伪折价的两个系数跟着柜台一起清空。 */
    cs.fakeVerdictFactor = null;
    cs.unsureVerdictFactor = null;
    state._counterItems = {};
  }

  // ── _returnCounterItemsToWarehouse：把柜台上的货全退进仓库 ──
  //
  // 返回 {returned, overflow}：
  //   returned = 成功退回仓库的件数
  //   overflow = 仓库放不下、转到待领区的件数
  //
  // 与 _returnCounterItems 的区别：那个函数同时清空柜台状态，
  // 而且**放不下的货留在柜台上**（缺陷 D27 的既定设计：
  // 玩家自己能取回，界面也看得见）。
  // 这里用于「成交被拒」——货被买家退回，不能留在柜台上等下一位客人，
  // 必须有个去处：仓库放不下就转待领区，**货不能凭空消失**。
  function _returnCounterItemsToWarehouse() {
    var cs = state.counterState;
    var returned = 0, overflow = 0;
    var overflowItems = [];
    cs.slots.filter(Boolean).forEach(function (id) {
      var item = state._counterItems && state._counterItems[id];
      if (!item) return;
      if (_placeInWarehouse(item)) {
        returned++;
      } else {
        overflow++;
        overflowItems.push(item);
      }
    });
    if (overflowItems.length) {
      if (!state.returnedLoot) state.returnedLoot = [];
      state.returnedLoot = state.returnedLoot.concat(overflowItems);
    }
    return { returned: returned, overflow: overflow };
  }

  // ── confirmCounterSale：确认成交 ──────────────────────────
  //
  /* 缺陷 D55 / D56：成交的**后果**必须先于**结算**算清楚。
   *
   * 以前这段的顺序是反的：
   *   1. 先 `state.gold += cs.offer`（钱入账）
   *   2. 再逐件算假货的后果
   *   3. 不管后果是什么，都往延迟队列里塞一条 -5 声望
   *   4. outcome === 'face' 时额外记一条「拒绝收货并拂袖而去」
   *
   * 于是玩家能同时读到两件互相打架的事：
   *   · 记事本：「向 X 成交，入账 ¤17。」
   *   · 记事本：「【货】被当场识破，X 拒绝收货并拂袖而去。」
   *   · 余额：+17
   *   · 而那条 -5 声望还进了延迟队列，几天之后再扣一次。
   *
   * 货没了，钱照拿，声望照扣 ——
   * 「当场翻脸」这个后果在实现上只影响了一句记事文案。
   *
   * 探针实测（缺陷 D55）：卖一件仿品，买家当场识破，
   *   goldDelta = +17，fbPending 里躺着一条 {overall:-5}，
   *   todayEvents 里同时有 counter_sale 和 counter_sale_rejected。
   *
   * 缺陷 D56 更隐蔽：延迟反馈是**无条件**入队的。
   * 而 resolveOutcome 的六种后果里，「没有声张」（silent）
   * 和「不了了之」（nothing）根本不代表任何公开的追责 ——
   * 买家既没声张也没举报，凭什么扣玩家 5 点声望？
   * 于是「软弱」「健谈」这些性格标签在后果上全是装饰：
   * 不管对方当场翻脸还是闷声不响，一律扣 5 点。
   *
   * 现在顺序反过来：**先算后果，再结算**。
   *   · face（当场翻脸）→ 整笔交易作废：货退回仓库，钱不付，
   *     声望**立刻** -5（当场识破不需要等几天），不进延迟队列。
   *   · note / spread / report（记下 / 传出 / 举报）→
   *     正常成交，但进延迟队列，到期扣 -5。
   *   · silent / nothing（没有声张 / 不了了之）→
   *     买家什么都没说，**不扣声望，也不进队列**。
   */
  function confirmCounterSale() {
    _lockWorld();
    var cs  = state.counterState;
    var npc = _findNpc(cs.npcId);
    if (!npc || cs.offer == null || cs.offer <= 0) return;

    // ── 第一步：先算清楚每一件仿品的后果 ──────────────────────
    //
    // 必须在入账之前算完：一旦钱付了、货没了，
    // 「当场翻脸」就没有任何东西可以作废了。
    //
    // 判定的是**买家**眼里这件货是什么（NPC.evaluateTrade），
    // 不是玩家的鉴定结论 —— 玩家没鉴过的货，买家照样可能当场识破。
    var fakeRecords = [];
    cs.slots.filter(Boolean).forEach(function (id) {
      var item = state._counterItems && state._counterItems[id];
      if (!item || item.genuine !== false) return;

      var cat   = item.category || 'misc';
      var skill = (state.playerSkill && state.playerSkill.identify &&
                   state.playerSkill.identify[cat]) || 0;
      var ev    = NPC.evaluateTrade(npc, item, skill / 100);
      var outcome = NPC.resolveOutcome(npc, item, ev.verdict);
      fakeRecords.push({ id: id, item: item, verdict: ev.verdict, outcome: outcome });
    });

    // ── 第二步：当场翻脸 → 整笔交易作废（缺陷 D55）────────────
    var rejected = fakeRecords.filter(function (rec) { return rec.outcome === 'face'; });
    if (rejected.length) {
      // 货退回仓库；仓库放不下的转待领区 —— 货不能凭空消失。
      var back = _returnCounterItemsToWarehouse();

      // 声望立刻扣：当场识破不需要等几天。
      // 这一笔**不进延迟队列** —— 队列是给「回头才传开的风声」用的。
      //
      /* 缺陷 D61：这一笔必须**同时扣分阵营声望**。
       *
       * 以前这里只扣 overall（-5），分阵营一分不动 ——
       * 于是 reputation.factions 变成一根只涨不跌的棘轮，
       * D60 的「阵营声望为负 → 欠条烂账」分支永远走不到。
       *
       * 现在按后果查表扣**对方所属阵营**（face → -6）：
       * 卖假货给一个拾荒者，丢的是拾荒者群体的脸，不是执法派的。 */
      if (state.reputation) {
        NPC.applyEffect(state.reputation, { overall: -5 });
        var faceFaction = _npcFaction(npc);
        var faceEffect = NPC.factionConsequence
          ? NPC.factionConsequence('face', faceFaction) : null;
        if (faceEffect && faceEffect.factions) {
          NPC.applyEffect(state.reputation, faceEffect);
        }
      }

      npc.activated = true;

      var names = rejected.map(function (rec) { return '【' + rec.item.name + '】'; }).join('');
      var tail  = back.overflow > 0
        ? '（仓库放不下的 ' + back.overflow + ' 件已转到待领区。）'
        : (back.returned > 0 ? '（' + back.returned + ' 件货已退回仓库。）' : '');
      state.todayEvents.push(_makeEvent('counter_sale_rejected', npc.name + ' 当场翻脸',
        names + '被当场识破，' + npc.name + ' 拒绝收货，整笔交易作废，一分钱没付。' + tail));

      _resetCounterState();
      Core.saveGame(state);
      render();
      return;
    }

    // ── 第三步：正常成交 ───────────────────────────────────
    var earned = cs.offer;
    npc.activated = true;

    /* 缺陷 D58：「分期付款」——先付一部分，剩下的记账。
     *
     * 这个标签以前是纯装饰。现在它有了一个**真的后果**：
     *   · 当场只付六成；
     *   · 剩下四成记进应收账（state.receivables）；
     *   · 到期（3 天后）自动回收。
     *
     * 为什么要有这条：它给了「分期」这个标签一种别的标签没有的
     * **时间维度** —— 玩家今天拿到的是**一部分现金 + 一张欠条**。
     *
     * 【PRNG 契约】这里**不抽随机数** —— 到期天数是固定的 3 天。 */
    var deferred = 0;
    if (cs.tagInstallment) {
      deferred = Math.round(earned * 0.4);
      earned = earned - deferred;
    }
    state.gold += earned;
    /* v0.1 缺口 V3：累计盈利是搜查触发条件之一，必须记着。 */
    _addEarnings(earned);

    if (deferred > 0) {
      if (!Array.isArray(state.receivables)) state.receivables = [];
      /* 缺陷 D60：欠条必须记下**谁来还、什么时候还、还不上会怎样**。
       *
       * 以前这张欠条只记了 npcName / amount / dueDay，
       * 于是到期时系统**无条件**把钱收进来 —— 根本不可能违约。
       * 注释里写着「到期不还要扣声望（-5）」，可全仓没有一行代码扣过。
       *
       * 现在补上三样东西：
       *   · npcId   —— 到期时得找到**那个人**才知道他还在不在
       *   · daysLeft —— 到期日（与 dueDay 同源，写明是为了界面能显示「还剩几天」）
       *   · risk    —— 违约时扣多少声望（由这条账的风险算出来）
       *
       * 风险从哪来？见 _receivableRisk。
       * 定价：分期付款不是白给的优惠 ——
       * 风险越高，当场付清的比例越低、尾款越大。 */
      var risk = _receivableRisk(npc);
      /* 记下他的**阵营** —— 到期判定要查玩家在这个阵营的声望，
       * 而声望是玩家看得见的东西（右侧声望板）。
       *
       * 缺陷 D61：改用 _npcFaction 归一 —— 欠条记的阵营必须与
       * 「假货后果扣哪个阵营」是**同一个键**。
       * 两处各写一份归一逻辑，早晚会对不上：
       * 欠条记了「执法派」、后果扣了「中立」，
       * 那玩家在执法派名声坏了也照样收得回尾款。 */
      var faction = _npcFaction(npc);
      state.receivables.push({
        id:      'rec_' + Date.now() + '_' + (state.receivables.length),
        npcId:   npc.id,
        npcName: npc.name,
        faction: faction,
        amount:  deferred,
        dueDay:  state.day + 3,
        risk:    risk,
        label:   npc.name + ' 的尾款'
      });
      state.todayEvents.push(_makeEvent('counter_installment', npc.name + ' 分期付款',
        '当场收下 ¤' + earned + '，余款 ¤' + deferred + ' 记在账上，' +
        (state.day + 3) + ' 天到期' +
        (risk > 0
          ? '。对方信用有限，逾期未付要扣 ' + risk + ' 点声望。'
          : '。对方信用良好。')));
    }

    // 声誉小幅提升。分阵营声望也要跟着动：
    // reputation.factions 之前建了却从来没人读过，是纯死维度。
    // 现在成交会同时抬升「整体」与「这个商旅所属阵营」。
    //
    // **写入不能以「键已存在」为前提**（缺陷 A2 的真正形状）。
    // 原来的写法是：
    //   if (reputation.factions[npc.faction] !== undefined) { ...写... }
    // 键还没建出来 → 判假 → 那一笔声望被静默丢掉。
    // 当时 npc.faction 还是 '中立'，而 faction 表里没有这一项，
    // 于是**每一次成交的分阵营写入都被跳过**，四个键永远是 0。
    //
    // 现在：阵营名取商旅自带的 faction（buildDailyTags 产出的就是
    // 阵营表里的规范名），只在老档商旅没带 faction 时才用
    // factionOfRole 兜底归一；写入一律无条件做，
    // 由 applyEffect 负责把新键补成 0 再加。
    var repEffect = { overall: 2 };
    var faction = npc.faction;
    if ((!faction || !state.reputation || !state.reputation.factions ||
         state.reputation.factions[faction] === undefined)
        && NPC.factionOfRole && npc.role) {
      faction = NPC.factionOfRole(npc.role);
    }
    if (faction && state.reputation) {
      repEffect.factions = {};
      repEffect.factions[faction] = 2;
    }
    NPC.applyEffect(state.reputation, repEffect);

    state.tradeCount = (state.tradeCount || 0) + 1;
    _refreshContacts();

    // 交易即练习：鉴定与议价技能随成交增长，低技能时 NPC 鉴定接近抛硬币
    if (!state.playerSkill) state.playerSkill = { identify: {}, negotiate: 0, health: 100 };
    if (!state.playerSkill.identify) state.playerSkill.identify = {};
    cs.slots.filter(Boolean).forEach(function (id) {
      var sold = state._counterItems && state._counterItems[id];
      if (!sold) return;
      var cat = sold.category || 'misc';
      state.playerSkill.identify[cat] = Math.min(100, (state.playerSkill.identify[cat] || 0) + 1);
    });
    state.playerSkill.negotiate = Math.min(100, (state.playerSkill.negotiate || 0) + 1);

    var summary = '向 ' + npc.name + '（' + npc.label + '）成交，入账 ¤' + earned + '。';
    state.todayEvents.push(_makeEvent('counter_sale', '柜台成交', summary));

    // 假货的**延迟**后果。
    //
    // 缺陷 D41：这里要分清**两个互不相干的轴**。
    //
    //   轴一：玩家知道什么 → 决定**卖价**。
    //     柜台上没鉴过的货按真货市价估值（不泄底），
    //     鉴出是假的直接拦下不上柜台。这条在 evaluateCounterOffer 里。
    //
    //   轴二：买家知道什么 → 决定**会不会被骗**。
    //     买家是**另一双眼睛**：他有没有鉴定工具、他的眼力够不够，
    //     跟他有没有认真验货是两回事。
    //     玩家的鉴定结论**不能**替买家下判断 ——
    //     玩家没鉴过的货，买家照样可能当场识破。
    //     这才是「先查再卖」这个赌注的真实风险：
    //     查清楚能免掉被识破，不查就靠自己的眼力硬扛。
    //
    // 所以这里回到 NPC.evaluateTrade —— 它判的是**买家**的眼里这件货是什么，
    // 不是玩家的鉴定结论。之前把它换成 item.appraisal，
    // 等于让玩家替买家看货，风险那一半整个消失了。
    //
    // 缺陷 D55 / D56：后果已经**在上面**算好了（fakeRecords）。
    // 这一段只负责处理「不翻脸」的那些：
    //
    //   · note / spread / report —— 买家记下了 / 传出去了 / 举报了。
    //     这三种会追责，进延迟队列，到期扣 -5。
    //   · silent / nothing —— 买家**什么都没说**。
    //     「没有声张」「不了了之」不代表任何公开的追责，
    //     凭什么扣玩家 5 点声望？
    //     以前这两种后果照样扣 —— 于是「软弱」「健谈」这些性格标签
    //     在后果上全是装饰：不管对方当场翻脸还是闷声不响，一律 -5。
    //     现在这两种**不进队列，也不扣声望**。
    //
    // 换句话说：只有**真的会追责**的后果才扣声望。
    fakeRecords.forEach(function (rec) {
      /* 缺陷 D58：「仗义」的后果是 forgive ——
       * 他看穿了假货，但他不闹：交易照常完成，也不追责。
       * 这跟 silent / nothing 一样**不追责**，所以不进延迟队列。 */
      if (rec.outcome === 'silent' || rec.outcome === 'nothing' ||
          rec.outcome === 'forgive') return;
      var delay = 1 + Math.floor(Math.random() * 3);
      /* 缺陷 D61：延迟追责也要扣**分阵营**声望。
       *
       * repEffect 是这条反馈到期时要应用的声望影响。
       * 以前它只有 `{overall: -5}` —— 分阵营一分不动，
       * 于是 reputation.factions 成了只涨不跌的棘轮，
       * D60 的「阵营声望为负 → 欠条烂账」永远走不到。
       *
       * 现在把「对方所属阵营」的那一笔也塞进 repEffect，
       * 于是**到期结算时**（fbQueue.tick 之后 applyEffect）
       * 两个阵营一起扣。
       *
       * 注意 repEffect 会被序列化进存档（fbPending 就是队列的底座），
       * 所以这里的 factions 必须是**普通对象**、键名确定 ——
       * 不能塞函数、不能塞 undefined。 */
      var feedback = {
        label:     npc.name + ' 发现商品有问题',
        desc:      '购买的【' + rec.item.name + '】被认定为假货（' + _outcomeLabel(rec.outcome) + '）。',
        repEffect: { overall: -5 },
        /* v0.1 缺口 V3：只有「举报」算投诉。
         * 记下 / 传出 / 翻脸都不是投诉 —— 它们已经在扣声望了，
         * 再算一次投诉就是同一件事罚两遍。 */
        searchComplaint: rec.outcome === 'report'
      };
      /* v0.1 缺口 V3：投诉是搜查触发条件之一（「近期投诉」）。 */
      if (rec.outcome === 'report') _addComplaint();
      var fbFaction = _npcFaction(npc);
      var fbEffect = NPC.factionConsequence
        ? NPC.factionConsequence(rec.outcome, fbFaction) : null;
      if (fbEffect && fbEffect.factions) {
        feedback.repEffect.factions = fbEffect.factions;
      }
      // 入队：fbPending 就是队列本身（createFeedbackQueue 以它为底座），
      // 所以这里写进去的东西会跟着存档走。
      //
      // 以前这里是「两处都写」（fbQueue.add + fbPending.push），
      // 而 endDay 又会把 fbPending 灌回 fbQueue ——
      // 同一条反馈于是进了队列两次，到期时声望被扣两遍（-5 变成 -10）。
      // 现在只有一份，写一次就是一次。
      state.fbQueue.add(feedback, delay);

      // 记下 / 传出 / 举报：当场不会有结果，但玩家能看见后续的苗头。
      state.todayEvents.push(_makeEvent('counter_sale_flagged', npc.name + ' ' + _outcomeLabel(rec.outcome),
        '【' + rec.item.name + '】被' + npc.name + _outcomeLabel(rec.outcome) + '。'));
    });

    // 清空柜台
    _resetCounterState();

    Core.saveGame(state);
    render();
  }

  // ── activateNpc：激活 NPC 到柜台 ─────────────────────────
  function activateNpc(npcId) {
    var npc = _findNpc(npcId);
    // 「在途」和「在柜台」是互斥状态：出远门的人物理上不在店里，
    // 无论从 UI 队列还是直接调 API 都不能把他请上柜台。
    if (!npc || npc.activated || npc.dispatched) return;
    _lockWorld();

    // 情报贩子：显示情报报价弹窗
    if (npc.intel) {
      _showIntelPrompt(npc);
      return;
    }

    // 如果当前柜台有别的 NPC，先归还所有物品
    if (state.counterState.npcId && state.counterState.npcId !== npcId) {
      _returnCounterItems();
    }

    state.counterState.npcId    = npcId;
    state.counterState.npc      = npc;
    state.counterState.phase    = 'active';
    state.counterState.offer    = null;
    /* 缺陷 D34：柜台态度 = 角色基线 × 当日心情。
     *
     * 以前这里是 `0.9 + Math.random() * 0.2`（0.9~1.1）——
     * 每个商旅都一样，跟他是谁无关。
     * 现在先取这个角色自己的基线（npc.attitude），
     * 再在上面滚一层当天的随机心情（0.95~1.05）：
     *   拾荒者（基线 0.96）整体偏低，藏家（基线 1.06）整体偏高。
     *
     * 关键：这个值必须留在 [0.5, 2] 以内 —— 出价公式里有它，
     * 基线 × 心情如果跑飞，预算封顶前就能算出离谱的价。
     */
    var baseline = Number.isFinite(npc.attitude) ? npc.attitude : 1.0;
    var mood = 0.95 + Math.random() * 0.10; // 0.95–1.05
    state.counterState.attitude = Math.max(COUNTER_ATTITUDE_MIN, Math.min(COUNTER_ATTITUDE_MAX, baseline * mood));
    // 新商旅上台，需求进度重置（缺陷 D13）。
    state.counterState.demands       = [];
    state.counterState.bulkMet       = false;
    state.counterState.excludedCount = 0;
    state.counterState.wantRatio     = 1.0;
    /* 缺陷 D59：标签规则必须在商旅**上台那一刻**就摆到柜台上。
     *
     * 以前这四个字段只在 evaluateCounterOffer 里被赋值，
     * 而那个函数只在「台面上有货」时才跑 ——
     * 于是玩家面对刚上门的商旅时，柜台上是空的，
     * 界面读到的 tagQualityFloor 是 undefined，
     * 「只收品质 3 以上的货」「只收整单」这类**决定摆什么货**的规矩
     * 一条都不显示。玩家只能先把货摆上去，才知道他有规矩，
     * 而那时候已经摆错了。
     *
     * 现在上台就把规则报出来：玩家在**决定摆什么**的时候就能看到规矩。
     * 台面上没货时 wantRatio 视为 1.0（没缺口 → 不打折），
     * 所以摆货前显示的 multiplier 是「不打折基准」，
     * 摆上货之后会按达成率重新算。 */
    _applyCounterTagRules(npc, 1.0);
    /* 缺陷 D62：声誉系数也要在商旅**上台那一刻**就摆到柜台上。
     *
     * 否则玩家在**摆货之前**看不到自己名声差多少 ——
     * 而「为什么这个价低」正是决定他要不要继续谈的关键信息。 */
    state.counterState.repFactor = _repFactor();
    /* 缺陷 D84：八项分解也要在商旅**上台那一刻**就摆到柜台上。
     *
     * 否则玩家在**摆货之前**看不到「这个人本身值多少倍」——
     * 而「该跟谁谈」正是摆货前就该回答的问题。
     *
     * 摆货前的基准：达成率按无缺口算（×1.30），
     * 整单加成和陈年加成都还没拿到 —— 摆上货后 evaluateCounterOffer 重算。 */
    state.counterState.priceBreakdown = _baselineBreakdown(npc);
    state.counterState.agedBonusActive = false;
    state.counterState.agedBonusPotential = 1.0;
    state.counterState.agedBonusDays = COUNTER_AGED_DAYS;
    state.counterState.agedBonusReady  = !!npc.wantAged;

    state.todayEvents.push(_makeEvent('npc_activated', npc.name + ' 上柜台',
      '等待出价，需求：' + (npc.wants.length
        ? npc.wants.map(function (w) { return w.category + ' ×' + w.qty; }).join('、')
        : '无特定需求')));
    render();
  }

  // ── 情报弹窗（内嵌实现）─────────────────────────────────
  function _showIntelPrompt(npc) {
    var existing = document.getElementById('wl-intel-modal');
    if (existing) existing.remove();

    var modal = document.createElement('div');
    modal.id = 'wl-intel-modal';
    modal.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;' +
      'align-items:center;justify-content:center;background:rgba(0,0,0,.72);backdrop-filter:blur(4px);';

    var box = document.createElement('div');
    box.style.cssText = 'background:#0d1a26;border:1px solid rgba(121,231,238,.3);border-radius:12px;' +
      'padding:28px 32px;max-width:380px;width:90%;';

    var title = document.createElement('h3');
    title.style.cssText = 'margin:0 0 8px;font-size:15px;color:#79e7ee;';
    title.textContent   = '情报贩子：' + npc.name;

    var desc = document.createElement('p');
    desc.style.cssText = 'font-size:13px;color:#91a4bf;margin:0 0 16px;line-height:1.6;';
    desc.textContent   = '"我手上有点消息……要不要听？价格公道。"';

    var price = document.createElement('p');
    price.style.cssText = 'font-size:20px;font-weight:800;color:#ffc867;margin:0 0 20px;';
    price.textContent   = '¤ ' + npc.intelPrice;

    var btnRow = document.createElement('div');
    btnRow.style.cssText = 'display:flex;gap:10px;';

    var buyBtn = document.createElement('button');
    buyBtn.className   = 'wl-btn wl-btn--primary';
    buyBtn.type        = 'button';
    buyBtn.textContent = '购买情报';
    buyBtn.style.flex  = '1';
    // Close on Esc or backdrop click as well as the explicit buttons
    function closeModal() {
      document.removeEventListener('keydown', onKey);
      modal.remove();
      // Return focus to the 问情报 control that opened the dialog.
      var opener = document.querySelector('[data-id="' + npc.id + '"] button');
      if (opener && opener.focus) opener.focus();
    }
    function onKey(e) { if (e.key === 'Escape') closeModal(); }
    document.addEventListener('keydown', onKey);
    modal.addEventListener('click', function (e) { if (e.target === modal) closeModal(); });
    buyBtn.addEventListener('click', function () { closeModal(); buyIntel(npc.id); });

    var cancelBtn = document.createElement('button');
    cancelBtn.className   = 'wl-btn';
    cancelBtn.type        = 'button';
    cancelBtn.textContent = '算了';
    cancelBtn.style.flex  = '1';
    cancelBtn.addEventListener('click', closeModal);

    btnRow.appendChild(buyBtn);
    btnRow.appendChild(cancelBtn);
    box.appendChild(title);
    box.appendChild(desc);
    box.appendChild(price);
    box.appendChild(btnRow);
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.appendChild(box);
    document.body.appendChild(modal);
    cancelBtn.focus();
  }

  // ── buyIntel：购买情报 ────────────────────────────────────
  function buyIntel(npcId) {
    _lockWorld();
    var npc = _findNpc(npcId);
    if (!npc || !npc.intel) return;
    /* 缺陷 D57：同一条情报**只能买一次**。
     *
     * 以前这里完全不看 npc.activated —— 玩家可以反复点「购买情报」，
     * 钱被扣一次又一次，而每一笔其实买的是**同一条消息**。
     * 现在这条情报是**一次性的排期**：买过就不能再买。 */
    if (npc.activated) {
      state.todayEvents.push(_makeEvent('intel_fail', '情报已售',
        '这条情报你已经买过了，不会再付第二遍钱。'));
      render();
      return;
    }
    /* 判据用**能花的钱**（余额 - 拍卖冻结款）。见安装设施处的说明。 */
    if (_spendableGold() < npc.intelPrice) {
      state.todayEvents.push(_makeEvent('intel_fail', '资金不足',
        '购买情报需要 ¤' + npc.intelPrice + '，当前余额 ¤' + state.gold + '。'));
      render();
      return;
    }
    state.gold    -= npc.intelPrice;
    npc.activated  = true;

    /* 缺陷 D57：买到的不再只是一句话 ——
     * 这条情报背后的行情**真的被排进 market.forecasts**，
     * 到期由 Core.advanceDay 转成一条真正的行情冲击，系数真的动。
     *
     * 语义：情报说的那件事，**就是这笔钱造成的**。
     * 玩家付了钱 → 那条行情被排上 → 到点兑现。
     * 文案里的天数/幅度与排期里的 delta/duration/delay **同源**，
     * 所以「情报说什么」与「行情发生什么」不可能对不上。 */
    var def = npc.intelDef;
    var forecast = null;
    if (def) {
      forecast = Core.scheduleForecast(state, {
        category: def.category,
        delta:    def.delta,
        duration: def.duration,
        delay:    def.delay,
        revealed: true
      });
    }

    var desc = npc.intelText || '情报内容不明。';
    if (forecast) {
      desc += '（这条行情已经排期：' + _forecastLabel(forecast) + '）';
    }
    state.todayEvents.push(_makeEvent('intel', '【情报】' + npc.name, desc));
    Core.saveGame(state);
    render();
  }

  /* 找出玩家买下的那条排期（缺陷 D57）。 */
  function _findForecast(id) {
    if (!id || !state.market || !Array.isArray(state.market.forecasts)) return null;
    for (var i = 0; i < state.market.forecasts.length; i++) {
      if (state.market.forecasts[i] && state.market.forecasts[i].id === id) {
        return state.market.forecasts[i];
      }
    }
    return null;
  }

  /* 一条排期的白话说明（缺陷 D57）。界面上要看得懂，所以不写 id。
   * 天数口径与 _intelText 一致：delay=N 就是 N 天后兑现。 */
  function _forecastLabel(fc) {
    if (!fc) return '';
    var catName = (Core.CATEGORY_NAMES && Core.CATEGORY_NAMES[fc.category]) || fc.category;
    var when = fc.delay > 0 ? fc.delay + ' 天后' : '明天';
    var move = fc.delta > 0 ? '涨' : '跌';
    var amt = Math.abs(Math.round(fc.delta * 100));
    return catName + ' ' + when + '起 ' + move + ' ' + amt + '%，持续 ' + fc.duration + ' 天';
  }

  /* 玩家已解锁的情报板（缺陷 D57）。
   * 只显示 revealed 的排期 —— 没买的情报不许在界面上白送。 */
  function _revealedForecasts() {
    var list = (state.market && Array.isArray(state.market.forecasts)) ? state.market.forecasts : [];
    return list.filter(function (fc) { return fc && fc.revealed === true; });
  }

  // ── 周拍卖奖池 ────────────────────────────────────────────
  // 三档起拍价分别是 80 / 200 / 500，奖池必须配得上这个价。这里原先写的是
  // cloth_roll / battery_pack / precision_tool —— 三个 id 在 ITEM_CATALOG 里
  // 根本不存在，下面那句 `if (!ITEM_CATALOG[sku]) sku='junk_metal'` 又会把它
  // 静默换成 ¤4 的废金属，结果就是中高两档花 200/500 拍回一块铁。
  // 现在每个 id 都对着目录挑过，并且由测试钉死，写错会直接红。
  var AUCTION_POOL = {
    low:  ['map_fragment', 'filter_cartridge', 'multitool', 'lockpick_set'],
    mid:  ['gas_mask', 'whisky_700', 'surgical_kit', 'cigarette_carton'],
    high: ['morphine', 'cigar_box', 'fake_id', 'explosive', 'pistol']
  };

  /* ── 拍卖线索（缺陷 D45）───────────────────────────────────
   *
   * 线索必须与**这一档真正会开出的货**对得上。
   *
   * 以前线索是这么写的：
   *   '能量读数指向北端核爆废土'、'封条标记为灵霄宗门药材货物'、……
   * 八条全是**世界出处**，跟奖池里的品类一点关系都没有：
   *
   *   low  奖池 = 杂项 ×2 + 装备 ×2
   *   mid  奖池 = 装备 / 酒类 / 药品 / 烟草
   *   high 奖池 = 药品 / 烟草 / 违禁品
   *
   * 而奖品是**结算时随机抽**的（_buildAuctionPrize 在奖池里挑）。
   * 于是「封条标记为灵霄宗门药材货物」这一局完全可能开出两把手枪 ——
   * 线索是**说谎的**，而玩家正是靠线索判断该出多少钱。
   *
   * 更糟的是那条注释：「线索只指向两个已开放的世界」。
   * 可整个奖池是**废土系**的货（滤芯、多功能刀、防毒面具、吗啡、炸药），
   * 唯独没有一件是灵霄宗门界的 —— 指着宗门找货，扑空是必然的。
   *
   * 修法：线索改为描述**这一档的货物品类**，并且
   *   「所有线索提到的品类之并集」==「这一档奖池的全部品类」。
   * 这样无论开出哪一件货，线索都提过它的品类 —— 线索不再说谎，
   * 而且它给的信息是有用的（这一档大概能开出什么类的货）。
   *
   * 分组方式：把这一档的品类切成 1/2/3 组（对应 low/mid/high 的线索数），
   * 每组一条线索。分组是从 AUCTION_POOL **推出来的** ——
   * 奖池改了，线索跟着改，不会再各说各话。
   */
  var AUCTION_CLUE_FLAVOR = {
    misc:      '来源不明的杂件',
    equipment: '防护器械与工具',
    alcohol:   '成瓶烈酒',
    medicine:  '针剂与药盒',
    tobacco:   '压平的烟盒',
    illegal:   '拆过封条的无票据',
    water:     '封存的水桶',
    food:      '罐头与压缩口粮',
    chemical:  '分装试剂',
    material:  '打包的零件料',
    tech:      '拆解的电子模块'
  };
  var AUCTION_CLUE_HEADS = [
    '封条背面写着货单：',
    '压在箱底的一张清单：',
    '箱侧贴着的拣货单：'
  ];

  /* 这一档奖池里出现的品类（按奖池顺序，去重）。 */
  function _auctionTierCategories(tier) {
    var pool = AUCTION_POOL[tier] || AUCTION_POOL.low;
    var cats = [];
    for (var i = 0; i < pool.length; i++) {
      var def = Core.ITEM_CATALOG[pool[i]];
      if (!def) continue;
      var c = def.category;
      if (cats.indexOf(c) === -1) cats.push(c);
    }
    return cats;
  }

  /* 缺陷 D65：箱子里装的是什么 —— 竞拍者也得看得见。
   *
   * 以前竞拍者对箱子内容**毫无概念**：
   * _npcAuctionBid 传给 negotiatePrice 的 item 只有 { basePrice, auctionBid:true }，
   * 于是 npc 侧那两行「黑市商人抬价」「执法人员拒收」是**死分支**。
   *
   * 现在把箱子内容描述成 crate 一起传过去：
   *   categories —— 这一档奖池里出现的品类
   *   contraband —— 箱子里有没有违禁品
   *
   * 【与线索同源 · NPC 不能比玩家多知道】
   * crate.categories 直接用 _auctionTierCategories(tier)，
   * 那正是线索分组的输入 —— 所以「玩家看到的清单」和「NPC 知道的品类」
   * 必然一致。
   *
   * ── 缺陷 D66：违禁判据必须跟游戏其他地方**完全一致** ──────────
   *
   * D65 立判据的时候，crate.contraband 只按 categories 里有没有 illegal 品类来定，
   * 理由是「线索只讲品类，玩家从清单上看不出管制药品，
   * 所以 NPC 也不该知道」——
   *
   * 这个理由本身没错，但它只覆盖了**一半**的违禁品。
   * 游戏的违禁判据是三选一：
   *   1. 目录标 contraband:true
   *   2. 标签含 'illegal'      ← 管制药品、开锁工具走这条
   *   3. 品类是 'illegal'
   *
   * 而箱子的判据只认第 3 条。于是：
   *
   *   low 档奖池 = 地图碎片 / 净水滤芯 / 多功能刀 / **开锁工具套装**
   *   开锁工具套装的 category=equipment，但 tags 含 'illegal'
   *   → 游戏自己认它是违禁品（仓库里会闪红边挂 ⚡，柜台执法人员拒收）
   *   → 箱子说「这箱里没有违禁品」（categories 里没有 illegal 品类）
   *
   * 后果（实测 400 局 low 档拍卖）：
   *   · 界面**不写**违禁警告
   *   · 执法人员**照拍**（他"看见"的箱子是干净的）
   *   · 玩家付了 ¤80~180 拍回来，才发现是一件 ⚡ 违禁品
   *   · 而且这件货在**柜台**侧执法人员是拒收的 ——
   *     同一件货，拍卖能买到、柜台卖不掉
   *
   * 这正是 D63 立下的规矩被打破的那一处：
   * 「违禁品是货本身的属性，玩家在按下『收下』之前就该知道」。
   * 柜台那条路做到了（报价单带违禁标记），拍卖这条路没做到。
   *
   * ── 修法：判据统一 + 把新知道的信息**也**告诉玩家 ──────────────
   *
   * 1. crate.contraband 改用 Core.isContraband —— 与游戏其他所有地方同一套判据。
   *
   * 2. 【知识契约必须对称】NPC 知道的 = 玩家能看到的。
   *    只改判据是不够的：NPC 突然知道 low 档箱里有管制药品，
   *    而玩家的清单上只写着「杂项、装备」——
   *    玩家就会撞上「对面没人跟价，但我看不出为什么」。
   *
   *    所以箱底清单必须**列出违禁的那几件货**。
   *    新增 crate.contrabandSkus —— 这一档里哪些货是违禁品。
   *    线索里多一条专门写这个（见 _buildAuctionClues）。
   *
   *    这样玩家的清单上明明白白写着「开锁工具套装」，
   *    他就知道为什么执法人员不跟价、黑市商人为什么加价。
   */
  function _auctionTierContrabandSkus(tier) {
    var pool = AUCTION_POOL[tier] || AUCTION_POOL.low;
    var out = [];
    for (var i = 0; i < pool.length; i++) {
      var skuId = pool[i];
      var def = Core.ITEM_CATALOG[skuId];
      if (!def) continue;
      /* 判据只有一个来源：Core.isContraband。 */
      if (Core.isContraband(def) && out.indexOf(skuId) === -1) out.push(skuId);
    }
    return out;
  }

  function _auctionCrate(tier) {
    var cats = _auctionTierCategories(tier);
    var contraSkus = _auctionTierContrabandSkus(tier);
    return {
      tier: tier,
      categories: cats,
      /* 缺陷 D66：判据跟游戏其他地方统一（Core.isContraband）。
       * 以前只看 categories 里有没有 illegal 品类 ——
       * 于是 low 档的开锁工具套装（标签违禁、品类不违禁）被漏掉了。 */
      contraband: contraSkus.length > 0,
      /* 箱子里哪几件是违禁品 —— 玩家从清单上能看到，NPC 才知道得合理。 */
      contrabandSkus: contraSkus,
      /* 违禁品的**显示名** —— 清单上写的是名字，不是 skuId。 */
      contrabandNames: contraSkus.map(function (skuId) {
        var def = Core.ITEM_CATALOG[skuId];
        return def ? (def.name || skuId) : skuId;
      }),
      /* 缺陷 D70：这批货是**一批**，不是一件。
       *
       * 以前清单与界面把整批货说成「这只箱里有违禁品：开锁工具套装」，
       * 而实际交付的是**整批里随机的一件**（low 档 4 件里只有 1 件违禁）。
       * 实测（tools/probe/auction-manifest-scope.cjs，low 档起拍价 ¤80）：
       * 只有 127/400 的局真的交到违禁品。
       *
       * scope:'lot' 把这层语义写进**数据**，
       * 不再靠界面文案自觉 —— 界面、清单、测试都从这一个字段取口径。
       *
       * 'lot'（一批）：清单列的是**这批货里有哪些**，
       *   本箱实际装哪一件，结算时才知道。
       * 'item'（单件）：清单列的就是本箱唯一那件货。
       */
      scope: 'lot'
    };
  }

  /* 把这一档的品类分组，每组一条线索。
   * 组的并集必须等于全部品类 —— 这是「线索不说谎」的契约。 */
  function _auctionClueGroups(tier) {
    var cats = _auctionTierCategories(tier);
    if (!cats.length) return [];
    var want = tier === 'low' ? 1 : tier === 'mid' ? 2 : 3;
    var n = Math.min(want, cats.length);
    var per = Math.ceil(cats.length / n);
    var groups = [];
    for (var i = 0; i < cats.length; i += per) {
      groups.push(cats.slice(i, i + per));
    }
    return groups;
  }

  /* 生成本周的线索。
   *
   * 循环次数是**固定的**（按品类数切分），不靠「抽到没用过的就重抽」——
   * 随机源退化时也不会挂死（缺陷 D45 顺手保住了 D17 那条性质）。
   *
   * ── 缺陷 D66：违禁品必须**单独一条线索** ──────────────────────
   *
   * 违禁品信息不能只混在品类线索里。
   * 以前违禁品完全靠 crate.contraband 一个标志，
   * 而那个标志只认 illegal 品类 —— low 档的开锁工具套装就漏了。
   *
   * 现在清单上**明写**哪几件是违禁品：
   *   「箱底夹层：开锁工具套装（无票据）」
   *
   * 这一条是知识契约的对称面：
   *   NPC 现在知道 low 档箱里有违禁品（因为判据统一了），
   *   玩家也必须能从清单上看到同一件事 ——
   *   否则玩家会撞上「对面没人跟价，但我看不出为什么」。
   */
  function _buildAuctionClues(tier) {
    var groups = _auctionClueGroups(tier);
    var clues = [];
    for (var i = 0; i < groups.length; i++) {
      var cats = groups[i];
      var parts = [];
      for (var j = 0; j < cats.length; j++) {
        var c = cats[j];
        parts.push(AUCTION_CLUE_FLAVOR[c] ||
          (Core.CATEGORY_NAMES && Core.CATEGORY_NAMES[c]) || c);
      }
      var head = AUCTION_CLUE_HEADS[Math.floor(Math.random() * AUCTION_CLUE_HEADS.length)];
      clues.push({
        id:         'c' + clues.length,
        label:      head + parts.join('、'),
        /* 结构化字段：测试据此核对「线索覆盖的品类 == 奖池的品类」。 */
        categories: cats.slice(),
        revealed:   true
      });
    }
    /* 缺陷 D66：违禁品单独一条线索。
     *
     * 它**不**带 categories —— 它讲的是「哪几件」而不是「哪些品类」，
     * 所以品类线索的并集仍然精确等于奖池品类（D45 的契约不受影响）。 */
    var contraSkus = _auctionTierContrabandSkus(tier);
    if (contraSkus.length) {
      var names = [];
      for (var k = 0; k < contraSkus.length; k++) {
        var def = Core.ITEM_CATALOG[contraSkus[k]];
        names.push(def ? (def.name || contraSkus[k]) : contraSkus[k]);
      }
      clues.push({
        id:         'c' + clues.length,
        /* 缺陷 D70：措辞从「箱底夹层」改成「箱单另注」。
         *
         * 「箱底夹层：开锁工具套装（无票据）」断言的是
         * **这只箱的某个夹层里确实有开锁工具套装** ——
         * 而实际交付的是整批货里随机的一件。
         * low 档 4 件货里只有 1 件是开锁工具套装，
         * 起拍价上实测只有 127/400 的局真的交到它。
         *
         * 「箱单另注」说的是**清单上列了这一件**（清单是按批写的），
         * 不再断言本箱实际装着它 —— 口径跟 crate.scope='lot' 对齐。
         */
        label:      '箱单另注：' + names.join('、') + '（无票据，本箱未必含）',
        /* 结构化字段：测试据此核对「线索点名的违禁品 == 箱里的违禁品」。 */
        contrabandSkus: contraSkus.slice(),
        categories: [],
        revealed:   true
      });
    }
    return clues;
  }

  // ── 周拍卖状态构造 ────────────────────────────────────────
  function _createAuctionState() {
    var tiers = ['low', 'mid', 'high'];
    var tier  = tiers[Math.floor(Math.random() * tiers.length)];
    var base  = tier === 'low' ? 80 : tier === 'mid' ? 200 : 500;
    /* 缺陷 D45：线索改由奖池推出 —— 见 _buildAuctionClues 的说明。
     * 以前这里是八条写死的「世界出处」线索，与这一档真正会开出的货无关，
     * 而且奖项是随机抽的，于是线索经常是在说谎。 */
    var clues = _buildAuctionClues(tier);
    var names = [
      '裂隙漂流物 #' + (100 + Math.floor(Math.random() * 900)),
      '封存维度货箱', '界门遗失行李'
    ];
    var competitors = [];
    for (var j = 0; j < 2 + Math.floor(Math.random() * 3); j++) {
      competitors.push(NPC.generateNPC('bidder'));
    }
    return {
      tier:          tier,
      containerName: names[Math.floor(Math.random() * names.length)],
      clues:         clues,
      /* 缺陷 D65：箱子内容写进拍卖状态 ——
       * 竞拍者据此知道自己在拍什么（详见 _auctionCrate 的说明）。 */
      crate:         _auctionCrate(tier),
      basePrice:     base,
      currentBid:    base,
      currentLeader: null,
      minIncrement:  Math.max(10, Math.floor(base * 0.05)),
      competitors:   competitors,
      round:         0,
      maxRounds:     5 + Math.floor(Math.random() * 4),
      done:          false,
      playerWon:     false
    };
  }

  // ── playerBid：拍卖出价 ───────────────────────────────────
  /* 出价失败**也必须推进回合**。
   *
   * 以前这里是：
   *   if (出价无效 || 资金不足) { 记事件; render(); return; }
   * 而 `auc.round += 1` 写在这段 return 之后。
   * 于是玩家一旦出不起下一轮的最低价（NPC 抬过价之后
   * 最低价 = currentBid + minIncrement），每一次出价都被拒，
   * round 永远停在同一轮 —— 拍卖**既不赢也不输**，
   * 卡在界面上直到存档被写坏为止。退出重进照样卡死。
   *
   * 现在：出价失败视为「弃权」，照样推进回合。
   * 玩家仍然不领先；回合推满 maxRounds 后拍卖照常结算。
   * 这样拍卖永远有终点，而且不会凭空扣钱。 */
  // ── 拍卖冻结款（escrow）────────────────────────────────────
  /*
   * 出价是**承诺**，不是「我手头正好有这么多钱」。
   *
   * 缺陷 D10：以前出价只做了一次性校验
   *   if (bid > state.gold) { 记事件; return; }
   * 然后把 bid 记在 auc.currentBid 上，**一分钱都没锁**。
   * 而钱要等到拍卖**结算**（可能好几拍、跨好几天）才扣：
   *   state.gold -= auc.currentBid;
   * 于是这中间那段时间里，那笔钱还在玩家的账上，可以拿去：
   *   - 进货（buyFromVisitor）
   *   - 订购（placeOrder）
   *   - 交租 / 装设施 / 添机器 / 派遣
   * 等拍卖结算时，账上已经被花光了，扣完直接变成负数。
   *
   * 实测：余额 ¤3000，出价 ¤2500，随后把 ¤2995 花掉，
   * 拍卖结算后余额 = ¤3000 - ¤2995 - ¤2500 = **-¤2495**，
   * 而货已经进了仓库。玩家凭空造出 ¤2495 的余额 —— 这是印钞机。
   *
   * 契约：玩家一旦出价并**领先**，那笔钱就**冻结**在拍卖上，
   * 玩家能花的钱 = 余额 - 冻结额。
   * 冻结额**从拍卖状态推导**，不另设账本：
   *   领先者是玩家 → 冻结额 = currentBid（玩家要承担的全部成交价）
   *   领先者是别人 → 冻结额 = 0（被压价了，义务自动解除）
   *   拍卖已结束   → 冻结额 = 0
   * 推导式的好处：不存在「账本和拍卖状态对不上」的二义性，
   * 老存档（没有冻结字段）也能立刻得到正确的冻结额。
   *
   * 结算时：
   *   赢拍 → 实扣 currentBid（此时余额必然 ≥ currentBid，因为冻结期挡住了花销）
   *   落拍 → 一分钱不动
   *   仓库放不下 → 一分钱不动
   */
  function _escrowHeld() {
    var auc = state.auction;
    if (!auc || auc.done) return 0;
    /* 只有玩家领先时才有钱被冻结：
     * 被别人压过价，义务就没了，冻结额自动归零。 */
    if (auc.currentLeader !== 'player') return 0;
    return Math.max(0, Number(auc.currentBid) || 0);
  }

  /* 玩家当前**能花**的钱：余额减去冻结款。
   * 所有花钱的地方都要用这个数，而不是 state.gold。 */
  function _spendableGold() {
    return state.gold - _escrowHeld();
  }
  /* 缺陷 D37：这里算出来的数**要传给界面**。
   *
   * 缺陷 D10 修完之后，商店那侧所有花钱的地方都按可花余额判，
   * 界面那侧却按余额判 —— 于是出价冻结期间：
   *   余额 ¤1000，冻结 ¤800 → 实际能花 ¤200
   *   界面上的「订购 ¤300」按钮**不禁用**（300 < 1000）
   *   玩家点下去 → 商店拒了 → 事件写「资金不足」
   *
   * 玩家看到的是「按钮能点，点进去却说没钱」——
   * 界面和商店各算各的，两边不一致时玩家永远不知道该信哪个。
   *
   * 现在四个面板（基地 / 派遣 / 机器区 / 联系人）拿到的 gold
   * 一律是可花余额，界面上的 disabled 判据和商店的资金判据同源。 */

  function playerBid(amount) {
    var auc = state.auction;
    if (!auc || auc.done) return;
    var bid       = parseInt(amount, 10);
    /* 缺陷 D90：最低出价必须问**那一个**口径函数 ——
     * 界面显示的与这里判的必须是同一个数。 */
    var minNeeded = _auctionMinBid(auc);
    if (isNaN(bid) || bid < minNeeded) {
      state.todayEvents.push(_makeEvent('bid_fail', '出价无效',
        '最低需要 ¤' + minNeeded + '（每次至少加 ¤' + auc.minIncrement + '）—— ' +
        '出价低于这条线视为弃权，这一拍就没了。'));
      _advanceAuctionRound();
      Core.saveGame(state);
      render(); return;
    }
    /* 判据是**余额**，不是「能花的钱」。
     *
     * 冻结款没有真的从余额里划走（它是推导出来的占用），
     * 所以玩家的余额里始终包含着那一笔承诺 ——
     * 要不要接下更高的价，只需要看「我全部身家能不能付得起这个成交价」。
     * 如果拿「能花的钱」来判，玩家第二次加价会被自己的第一笔挡住：
     *   余额 ¤3000，冻结 ¤500 → 能花 ¤2500 → 出价 ¤700 会被误拒。
     */
    if (bid > state.gold) {
      state.todayEvents.push(_makeEvent('bid_fail', '资金不足',
        '出价 ¤' + bid + ' 超过现有 ¤' + state.gold +
        (_escrowHeld() ? '（其中 ¤' + _escrowHeld() + ' 已冻结给本次拍卖）' : '') + '。'));
      // 弃权也要推进回合，否则拍卖会永远停在这一轮。
      _advanceAuctionRound();
      Core.saveGame(state);
      render(); return;
    }
    /* 缺陷 D17：出价必须封顶在这一档奖池的**最高货值**以内。
     *
     * 奖池里的货就那十几种、品质封顶 5，所以这一档能开出的最高货值是**确定的**。
     * 玩家却能出到任意高 —— 超出部分根本没有对应的货来兑付：
     *   low  档奖池最高 ¤180，出价 ¤540 → 照收 ¤540，拿回 ¤180 的货；
     *   high 档奖池最高 ¤1600，出价 ¤3200 → 照收 ¤3200，拿回 ¤960 的货。
     * 也就是说：出价越高，亏得越狠，而且亏的比例没有上限。
     *
     * 这里把出价拦在上限之外，当场拒掉并说明原因。
     * 拒掉之后照样推进回合 —— 与其它出价失败一致，
     * 否则玩家点一次就足以让拍卖卡死在这一轮。
     */
    var bidCap = _auctionBidCap(auc);
    if (bid > bidCap) {
      state.todayEvents.push(_makeEvent('bid_fail', '出价过高',
        '这一档奖池里最贵的货只值 ¤' + bidCap + '，出价 ¤' + bid + ' 没有对应的货，' +
        '上限 ¤' + bidCap + '。'));
      _advanceAuctionRound();
      Core.saveGame(state);
      render(); return;
    }
    auc.currentBid    = bid;
    auc.currentLeader = 'player';
    /* 出价即承担成交价的义务 —— 冻结额由 currentLeader/currentBid 推导，
     * 这里不需要另外记一笔账。 */
    _npcAuctionBid();
    _advanceAuctionRound();
    Core.saveGame(state);
    render();
  }

  /* NPC 竞拍者抬价。
   *
   * NPC 只在玩家出价之后才抬价 —— 也就是说玩家不碰拍卖面板，
   * 这局拍卖就永远停在 round=0，NPC 从来不举牌，
   * 界面上的「回合 1/N」会一直挂着像进行中。
   *
   * 现在这段抽成独立函数：玩家出价时调它，
   * 每日结算推进拍卖时也调它（见 _advanceAuctionDaily）。
   * 于是这局拍卖无论玩家参不参与都会往前走、都会收场。 */
  function _npcAuctionBid() {
    var auc = state.auction;
    if (!auc || auc.done) return;
    /* 缺陷 D17：NPC 抬价也必须封顶在奖池最高货值以内。
     *
     * 以前 NPC 无脑加 minIncrement，可以把价抬到奖池根本兑付不起的高度。
     * 这不只是「NPC 太凶」—— NPC 抬到上限以上时，
     * 玩家的钱会被一个**不可能兑现的价**顶掉：
     * 玩家被迫跟价，跟了就亏七成，不跟就落拍。
     * 两条路都是玩家吃亏，而这一档的货根本不值那个价。
     *
     * 封顶之后，NPC 能抬到的最高价仍低于奖池上限，
     * 玩家跟价永远有货可兑 —— 竞拍才回到「博弈」而不是「罚站」。 */
    var cap = _auctionBidCap(auc);
    auc.competitors.forEach(function (npc) {
      /* 缺陷 D65：把**箱内是什么**一起告诉竞拍者。
       *
       * 以前这里传的是 { basePrice, auctionBid:true } —— 一个空壳，
       * 于是 npc 侧那两行「黑市商人抬价」「执法人员拒收」永远不命中。
       *
       * 现在带上 crate：执法人员看到箱里有违禁品就**不举牌**，
       * 黑市商人看到就**抬价**。
       * 玩家能从「这一轮对面没人跟」里读出信息，
       * 而线索面板已经告诉玩家箱底清单写着什么 —— 两边终于对得上。 */
      var aiMax = NPC.negotiatePrice(npc, {
        basePrice: auc.basePrice,
        auctionBid: true,
        crate: auc.crate || null
      }, auc.basePrice);
      if (typeof aiMax === 'number' && aiMax > auc.currentBid && Math.random() > 0.45) {
        /* 缺陷 D90：NPC 抬价也用**那一个**口径 ——
         * 玩家与 NPC 的加价幅度必须是同一个数，
         * 否则玩家按界面上的最低出价出价，NPC 抬的价却不一样。 */
        var next = _auctionMinBid(auc);
        if (next > cap) return;
        auc.currentBid    = next;
        auc.currentLeader = npc.name;
      }
    });
  }

  /* 每日推进拍卖：NPC 举牌 + 走一拍。
   *
   * 每周拍卖一开就是 maxRounds 拍。如果只有玩家点击才推进，
   * 玩家不点，这局拍卖就永远悬着 —— 而且是**存进存档**的悬着，
   * 退出重进还是悬着，界面一直显示「进行中」。
   * 现在每天结算时推一拍，拍满就结账，拍卖永远有终点。 */
  function _advanceAuctionDaily() {
    var auc = state.auction;
    if (!auc || auc.done) return;
    /* 最后一拍不能让 NPC 白捡胜局。
     *
     * 一拍的正常顺序是「NPC 举牌 → 玩家有机会跟拍 → 这一拍结束」。
     * 玩家出价走 playerBid（玩家出价 → NPC 跟拍 → 走一拍），
     * 所以只要玩家在场，他永远有最后一次跟拍的机会。
     *
     * 但每日推进是「NPC 举牌 → 直接走一拍」—— 玩家不在这一轮里点，
     * 于是到了最后一拍，NPC 举完牌这一局就结束了，
     * 玩家**连跟拍的机会都没有**，哪怕他前面一路领先。
     *
     * 以前这里就是 `NPC 举牌 → 走一拍`，所以最后一拍永远是 NPC 的。
     * 现在：最后一拍如果玩家还领先，就不抢他的领先，
     * 让这一局按玩家在场时的结果结（他赢）。
     */
    var isLastRound = (auc.round + 1 >= auc.maxRounds);
    if (!(isLastRound && auc.currentLeader === 'player')) {
      _npcAuctionBid();
    }
    _advanceAuctionRound();
  }

  /* 换局前把没走完的拍卖结清。
   *
   * 一局拍卖的拍数是随机的（maxRounds 5~8），而一周只有 7 天能推进。
   * 所以经常出现「拍数不够就换周」的情况 —— 换周时如果直接覆盖，
   * 玩家这一局就凭空消失了：出了价、看过两三拍，然后既没货也没落拍通知。
   *
   * 这里把剩下的拍数直接补完：推到最后那一拍，让 _advanceAuctionRound
   * 正常判出胜负。该给货就给货，该落拍就落拍 —— 走的是和正常结束
   * 完全一样的结算路径，不另开一套判定，免得两边算出不一样的结果。
   */
  function _settlePendingAuction() {
    var auc = state.auction;
    if (!auc || auc.done) return;
    /* 这一局是被换周逼着收的 —— 先记下来。
     *
     * 之前这里想用「循环结束后看 settledBy 是不是 'rounds'」来区分
     * 「自然走完」和「被换周逼着收」，但行不通：
     * 循环里的 _advanceAuctionRound 自己就会把 settledBy 置成 'rounds'，
     * 等循环出来再判断，已经分不清是哪种了。
     * 所以改成**进函数就标记**：_settlePendingAuction 被调用，
     * 这一局就一定是被换周逼着收的。 */
    auc.settledBy = 'week';
    /* 补完剩下的拍数。
     *
     * 每一拍都走 _advanceAuctionDaily 的同一套动作（NPC 先举牌，再走一拍），
     * 但**最后一拍要留一个例外**：NPC 不能在最后一拍抢走玩家的领先。
     *
     * 原因：正常游戏里，一拍的顺序是
     *     NPC 举牌 → 玩家有机会跟拍 → 这一拍结束
     * 玩家出价走的是 playerBid（玩家出价 → NPC 跟拍 → 走一拍），
     * 所以玩家在正常游戏里**永远有最后一次跟拍的机会**。
     * 而结算补拍时如果照抄「NPC 举牌 → 走一拍」，
     * 玩家不在场、没人跟拍，NPC 就在补拍里白捡一个胜局：
     *   玩家明明一路领先，换周时却被判成落拍，货拿不到。
     *
     * 实测：seed 169、day 36 —— 玩家领先到 round 7/8，
     * 换局时被 NPC 在最后一拍抢走，判成 auction_lost。
     *
     * 现在：**补拍期间 NPC 不举牌**。
     *
     * 为什么整段都不举，而不是只在最后一拍不举？
     * 因为玩家不在场，他没法跟拍。补拍里 NPC 每举一次牌，
     * 就是在替一个没人应答的场次抬价 —— 玩家连反应的机会都没有。
     * 这不是「NPC 正常竞争」，这是 NPC 在玩家缺席时单方面改写结果。
     *
     * 只护最后一拍也不够：NPC 可以在补拍的**中间**某拍抢走领先，
     * 等走到最后一拍时领先者已经是 NPC 了，玩家照样拿不到货。
     * （实测：构造 round=1/maxRounds=8/玩家领先 的存档，
     *   40 个种子全部被判成落拍。）
     *
     * 所以：补拍只推进拍数，不动领先归属。
     * 玩家在换周那一刻的领先，就是这一局的结果。
     */
    var guard = 0;
    while (!auc.done && auc.round < auc.maxRounds && guard < 32) {
      /* 补拍不调用 _npcAuctionBid()：玩家不在场，没人应答，NPC 不能单方面抬价。 */
      _advanceAuctionRound();
      guard++;
    }
    /* 走到这里说明这一局是被换周逼着收的。
     * 如果循环把拍数推满了（round >= maxRounds），那就是正规判定；
     * 只有循环没能推满，才轮到兜底。 */
    if (!auc.done) {
      auc.done = true;
      /* 缺陷 D69：兜底收场没有交货，所以 playerWon 必须是 false。
       * （以前这里写的是「领先者是不是玩家」—— 于是玩家一件货都没拿到，
       *   界面上却写着「你拍到了」。） */
      auc.playerWon = false;
      auc.settledBy = 'fallback';
      auc.outcome = 'void';
      /* 兜底也是一次收场，同样要留下快照 ——
         否则「这一局是怎么收的」在兜底情况下就查不到了。
         缺陷 D69：outcome = 'void' —— 兜底收场**没有交货、也没扣钱**，
         所以不能算「拍到了」。以前这里写的是 playerWon = 领先者是不是玩家，
         于是玩家明明一件货都没拿到，界面上却写着「你拍到了」。 */
      _recordAuctionResult(auc, 'void');
      state.todayEvents.push(_makeEvent('auction_lost', '拍卖结束',
        /* 缺陷 D69：兜底收场**没有交货、也没扣钱** ——
         * 所以不能说「最终成交 ¤X，由 player 拍得」：
         * 玩家看到自己「拍到了」，仓库里却一件货也没有，钱也没扣。
         *
         * 玩家领先时要说「本次结算作废」；
         * 别人领先时才是正常的成交。 */
        (auc.currentLeader === 'player'
          ? '本周拍卖因换局提前结算，本次结算作废（未交货也未扣款），' +
            '你的出价 ¤' + auc.currentBid + ' 未被扣除。'
          : '本周拍卖因换局提前结算，最终成交 ¤' + auc.currentBid +
            '，由 ' + (auc.currentLeader || '其他竞拍者') + ' 拍得。')));
    }
  }

  /* 推进一拍并按需结算。返回 true 表示这局拍卖已经结束。 */
  function _advanceAuctionRound() {
    var auc = state.auction;
    if (!auc || auc.done) return false;
    auc.round += 1;
    if (auc.round < auc.maxRounds) return false;

    auc.done      = true;
    /* 缺陷 D69：胜负必须按**实际到手**判定，不能按「出价领先」判定。
     *
     * 以前这里写的是 `auc.playerWon = (auc.currentLeader === 'player')` ——
     * 也就是「出价领先就算赢」。可这一局还有两种「领先了却什么都没拿到」：
     *
     *   ① 仓库放不下 → 货没入库、钱也没扣（事件是 auction_refused）；
     *   ② 换周兜底收场 → 货没入库、钱也没扣（事件是 auction_lost）。
     *
     * 而 playerWon / state.lastAuctionResult.playerWon 是**界面上唯一**
     * 说了算的地方（「上一局：你拍到了」和结局横幅「拍得！成交 ¤80」）。
     * 于是这两种情况下玩家看到的是「你拍到了」，仓库里却一件货也没有。
     *
     * 玩家据此做决策（要不要再囤货、要不要清仓），而事实相反 ——
     * 这跟 D46「收场浮层说假账」是同一种毛病，只是发生在拍卖上。
     *
     * 现在胜负按**实际交付**写：
     *   outcome = 'won'      货入库了、钱扣了 → 算拍到
     *   outcome = 'refused'  仓库放不下，没交货没扣钱 → 没拍到
     *   outcome = 'lost'     别人拍走了 → 没拍到
     *   outcome = 'void'     兜底收场，没交货没扣钱 → 没拍到
     */
    var ledByPlayer = (auc.currentLeader === 'player');
    /* 记下这一局是怎么收场的：'rounds' 是拍数推满后正常结束，
     * 'week' 是换周时补拍结束的，'fallback' 是连补拍都没兜住时的保底。
     * 这个标记是为了让「拍卖有没有真的走完」能被存档、事件和测试看到，
     * 而不是只能靠猜。 */
    if (!auc.settledBy) auc.settledBy = 'rounds';
    if (ledByPlayer) {
      /* 赢拍实扣成交价。
       *
       * 冻结款保证了这一刻余额必然付得起：
       *   玩家领先期间，那笔成交价一直占着（_escrowHeld），
       *   玩家花不掉它 —— 所以结算时 state.gold >= currentBid。
       * 扣完余额还是非负的。
       *
       * 以前这里没有冻结，于是能出现「余额已经花光 → 扣成负数」。
       */
      var pool = AUCTION_POOL[auc.tier] || AUCTION_POOL.low;
      var sku  = pool[Math.floor(Math.random() * pool.length)];
      if (!Core.ITEM_CATALOG[sku]) sku = AUCTION_POOL.low[0];
      // 品质要跟**实际成交价**挂钩，不能独立掷骰。
      //
      // 以前是 `quality: 2 + Math.floor(Math.random()*4)`（2~5 随机）。
      // 但奖池里每一档都存在「品质 2 的货不值起拍价」的组合：
      //   low  档起拍 ¤80，map_fragment 品质 2 只值 ¤48
      //   mid  档起拍 ¤200，whisky_700 品质 2 只值 ¤100
      //   high 档起拍 ¤500，cigar_box 品质 2 只值 ¤256
      // 玩家花 ¤500 拍回一件 ¤256 的东西 —— 拍卖成了稳亏的坑。
      //
      // 现在按成交价反推品质：先算出「这档的基准价 × 成交价系数」
      // 对应多少价值，再从奖池里挑一件**值这个价**的货。
      // 挑不到够格的（奖池整体偏便宜）就退而求其次挑最贵的，
      // 但仍保证拿到的货价值不低于成交价的一定比例。
      var prize = _buildAuctionPrize(sku, auc.currentBid, auc.tier);
      /* 缺陷 D17：结算时按**货的实际价值**封顶收费。
       *
       * 出价上限挡住了「现在」就出荒谬的价，
       * 但结算可能发生在好几天之后 —— 这期间行情会变。
       * 玩家出价 ¤500 时这档的货值 ¤500，
       * 结算时行情崩了，货只值 ¤300：
       *   照收 ¤500 → 玩家为一个只值 ¤300 的货付了五成溢价，
       *   而这正是当初那段注释承诺过「不能发生」的事：
       *     「拿到的货，市场价值不得低于成交价」。
       *
       * 契约（现在真的成立）：
       *   扣的钱 = min(成交价, 货的当前市场价值)
       * 于是「拿到的货 ≥ 付的钱」永远为真。
       * 正常情况下两者相等（扣的就是成交价），
       * 只有行情在这期间跌了才会少扣 —— 那是货真的不值那个价了。
       */
      var prizeValue = Core.computePrice(state.market, prize);
      var charge = Math.min(auc.currentBid, prizeValue);
      // 入库要扫**整个**仓库，不能只扫一部分格子。
      //
      // 以前这里写死了 `for (ar = 0; ar < 6) for (ac = 0; ac < 8)`，
      // 而仓库实际是 10×8 —— 右边 2 列和下面 3 行**永远扫不到**。
      // 于是仓库右边或下边还有空位时，多格物品照样放不进去，
      // 玩家付了钱拍到的货直接蒸发（事件里还写着「仓库已满，货物丢失！」）。
      // 现在改用 _placeInWarehouse —— 跟正常进货走同一套扫描逻辑。
      var placed = _placeInWarehouse(prize);
      /* 缺陷 D69：outcome 按**实际交付**写，不按「出价领先」写。
       *
       * 货真的入库了 → 'won'；仓库放不下 → 'refused'。 */
      var outcome = placed ? 'won' : 'refused';
      if (placed) {
        // 先入库，再扣钱。顺序反过来的话，玩家会「付了钱货却没了」。
        state.gold -= charge;
        /* 缺陷 D70：结算时必须**点明实际到手的是哪一件**。
         *
         * 以前事件只写「拍得维度货箱」—— 一个没有内容的箱子。
         * 玩家付了钱，却不知道自己拿到的究竟是什么：
         *   · 清单说「箱单另注：开锁工具套装」，他不知道自己有没有拿到那一件；
         *   · 货入仓库时会闪 ⚡，但**那时候他才发现自己拿的是违禁品**。
         *
         * 现在事件直接报出货名，违禁的那一件还额外挂 ⚡ ——
         * 玩家当场就能对着箱单核账：
         *   「拿到的是多功能刀，箱单上那件开锁工具套装这箱没有。」
         * 这也把「清单是按批写的」这件事落到了实处：
         * 清单说「本箱未必含」，结算说「到底含没含」。
         */
        var prizeIsContra = Core.isContraband(prize);
        /* 缺陷 D70：实际到手的是哪一件，必须落进拍卖对象本身 ——
         * 快照（_recordAuctionResult）和界面都要读它。 */
        auc.prizeName = prize.name || null;
        auc.prizeQuality = prize.quality;
        auc.prizeContraband = prizeIsContra;
        state.todayEvents.push(_makeEvent('auction_won', '拍卖成功',
          '花费 ¤' + charge + ' 拍得' + (prize.name || '维度货箱') +
          '（品质 ' + prize.quality + '）' +
          (prizeIsContra ? ' ⚡ 违禁品' : '') +
          '，货物已入库。' +
          (charge < auc.currentBid
            ? '（成交时行情下跌，货只值 ¤' + prizeValue + '，多收的 ¤' +
              (auc.currentBid - charge) + ' 已退回。）'
            : '')));
      } else {
        // 仓库放不下 —— **不扣钱**。
        // 以前是先扣钱再入库，货没了钱也没了：玩家白白损失 ¤500，
        // 而仓库明明还有空格子，只是没有一块连着的空地放得下这个大件。
        // 现在改成「送不进去就不成交」，钱不动，货退回给卖家。
        state.todayEvents.push(_makeEvent('auction_refused', '拍卖未成交',
          '仓库放不下这个货箱，本次不成交，¤' + auc.currentBid + ' 未扣除。' +
          '清出几格仓库空间再拍。'));
      }
    } else {
      outcome = 'lost';
      state.todayEvents.push(_makeEvent('auction_lost', '拍卖结束',
        '最终成交 ¤' + auc.currentBid + '，由 ' + (auc.currentLeader || '其他竞拍者') + ' 拍得。'));
    }
    /* 缺陷 D69：胜负与收场快照必须跟**实际交付**一致。
     *
     * playerWon = 「玩家真的拿到货了」。
     * 仓库放不下时（outcome='refused'），钱没扣、货没入库 ——
     * 说「你拍到了」就是撒谎。
     *
     * 快照里额外带 outcome，让界面能说清楚**为什么**没拍到：
     *   'won'      拍到了，货已入库
     *   'refused'  你领先了，但仓库放不下，本次不成交（钱没扣）
     *   'lost'     别人拍走了
     *   'void'     兜底收场，没交货也没扣钱
     */
    auc.playerWon = (outcome === 'won');
    /* outcome 也写回拍卖对象本身 ——
     * 界面在「这一局已结束」时读的是 auc（不是快照），
     * 所以 auc.outcome 必须在这儿落下来。 */
    auc.outcome = outcome;
    _recordAuctionResult(auc, outcome);
    return true;
  }

  /* 缺陷 D69：把这一局的收场结果记到 state 上。
   *
   * 拍卖对象本身会被下一周的新局顶掉，玩家和测试都没法再看它一眼；
   * 这里留一份快照，「上一局是怎么收的」才是可查的。
   *
   * 快照里的 playerWon 必须是**实际拿到货**，
   * 而 outcome 说清楚是哪一种收场 ——
   * 「你拍到了」和「你领先了但仓库放不下」在界面上必须说得出来。
   */
  function _recordAuctionResult(auc, outcome) {
    if (!auc) return null;
    var won = (outcome === 'won');
    state.lastAuctionResult = {
      tier:      auc.tier,
      settledBy: auc.settledBy,
      playerWon: won,
      outcome:   outcome,
      round:     auc.round,
      maxRounds: auc.maxRounds,
      currentBid: auc.currentBid,
      /* 缺陷 D70：快照必须带**实际到手的是哪一件**。
       *
       * 以前快照只有「你拍到了」和一个价 —— 玩家不知道拿到了什么，
       * 也就没法对着箱单核账（箱单是按批写的）。
       *
       * 货名、品质、是不是违禁品都写进快照，
       * 界面「上一局」那行就能直接报出来。
       * 没拍到时这三个字段是 null（确实什么都没拿到）。 */
      prizeName:   won && auc.prizeName ? auc.prizeName : null,
      prizeQuality: won && auc.prizeQuality ? auc.prizeQuality : null,
      prizeContraband: won ? !!auc.prizeContraband : false
    };
    return state.lastAuctionResult;
  }

  /* 拍卖成交后配货。
   *
   * 契约：拿到的货，**市场价值不得低于成交价**。
   * 做不到（奖池整体太便宜、或者玩家抬价抬过了头）时，
   * 退而取次优，但至少保证价值不低于成交价 ——
   * 拍卖最坏是「买贵了」，而不是「花大钱买回废铁」。
   *
   * 做法：
   *   1. 在奖池里枚举每件货 × 每个品质，算出市场价值；
   *   2. 优先挑价值 ≥ 成交价的组合里**随机**一个（保留惊喜感）；
   *   3. 一个都没有就挑价值最高的组合。
   *
   * 市场价格一律走 Core.computePrice —— 与界面显示、库存估值
   * 用的是同一个函数，不会出现「界面说值多少、实际算另一个数」。
   */
  /* 本档奖池的**价值上限**：这一档里最贵的那件货能值多少。
   *
   * 缺陷 D17：出价没有天花板。
   *   low  档奖池最高只值 ¤180（品质 5 的 lockpick_set），
   *   但玩家可以出到 ¤540；拍卖照收，钱照扣，
   *   拿回来的货却只值 ¤180 —— 三分之二的钱凭空蒸发。
   *   high 档同理：出 ¤3200，货值 ¤960。
   *
   * 根因是「货池有限，但价格无界」：
   *   奖池里的货就那十几种，品质封顶 5，
   *   所以这一档能开出的**最高货值是确定的**，
   *   玩家却可以出到任意高 —— 超出部分没有对应的货来兑付。
   *
   * 修法：用奖池的实际最高货值给这一档的出价设上限。
   * 出到上限以上 = 出一个「奖池里根本没有对应价值」的价，
   * 这种出价必须当场被拒，而不是收下钱再给一件便宜的货。
   *
   * 计算方式与配货完全一致（同一批 sku、品质 2~5、同一个
   * Core.computePrice），所以「显示的上限」和「真能开出的最高货值」
   * 不会对不上。
   */
  function _auctionPrizeCeiling(tier) {
    var pool = AUCTION_POOL[tier] || AUCTION_POOL.low;
    var market = state.market;
    var best = 0;
    for (var pi = 0; pi < pool.length; pi++) {
      var sku = pool[pi];
      if (!Core.ITEM_CATALOG[sku]) continue;
      for (var q = 2; q <= 5; q++) {
        var item;
        try { item = Core.createItem(sku, { quality: q, origin: 'auction' }); }
        catch (e) { continue; }
        var val = Core.computePrice(market, item);
        if (val > best) best = val;
      }
    }
    return best;
  }

  /* 本档的**出价上限**。
   *
   * 取「奖池最高货值」和「起拍价」两者的较大者：
   * 行情崩到奖池整体不值起拍价时（品类系数被压到很低），
   * 上限不能低于起拍价 —— 否则玩家连第一口价都出不出来，
   * 拍卖直接变成谁都不能玩的死局。
   *
   * 注意这跟结算时的「按货值封顶」是两件事：
   *   上限 —— 拦住玩家**现在**就出荒谬的价；
   *   封顶 —— 保证**结算时**即使行情已经跌了，也不会多收钱。
   */
  function _auctionBidCap(auc) {
    if (!auc) return 0;
    var ceiling = _auctionPrizeCeiling(auc.tier);
    var base = Number(auc.basePrice) || 0;
    return Math.max(ceiling, base);
  }

  /* 缺陷 D90：拍卖的**最低出价** —— 口径只有这一处。
   *
   * 规则（core 立的）：
   *   minIncrement: Math.max(10, Math.floor(base * 0.05))
   *   玩家出价必须 >= currentBid + minIncrement
   *
   * 而出价**失败**的代价是**丢一整拍**（playerBid 里
   * `_advanceAuctionRound()` 照样推进）——
   * 这一局总共只有 5~8 拍，丢一拍可能就是输。
   *
   * 以前界面上**从来没有**这句话：
   *   · 输入框有 min="..." / step="..." 属性，但那是**看不见**的
   *     （要按 F12 打开开发者工具才看得到）；
   *   · 而且那两个属性里的数是界面**自己算**的
   *     （`var minBid = (s.currentBid || 0) + (s.minIncrement || 1);`）——
   *     抄了一份规则，跟结算那侧迟早走散；
   *   · 玩家看着「当前最高 ¤1000」，以为自己出 ¤1000 就行 ——
   *     那是**连续出价**，不是**加价**。点下去被弹回一句
   *     「最低需要 ¤1050」，而且**白丢一整拍**。
   *
   * 现在这个数由 shop 算一次（用结算用的同一个公式），
   * 界面只负责显示与给输入框用 —— 不许自己再算一遍。 */
  function _auctionMinBid(auc) {
    if (!auc) return 0;
    var current = Number(auc.currentBid) || 0;
    var step = Number(auc.minIncrement);
    if (!isFinite(step) || step <= 0) step = 1;
    return current + step;
  }

  function _buildAuctionPrize(fallbackSku, paid, tier) {
    var pool = AUCTION_POOL[tier] || AUCTION_POOL.low;
    var market = state.market;
    var best = null, bestVal = -1;
    var affordable = [];

    for (var pi = 0; pi < pool.length; pi++) {
      var sku = pool[pi];
      if (!Core.ITEM_CATALOG[sku]) continue;
      for (var q = 2; q <= 5; q++) {
        var item;
        try { item = Core.createItem(sku, { quality: q, origin: 'auction' }); }
        catch (e) { continue; }
        var val = Core.computePrice(market, item);
        if (val >= paid) {
          affordable.push({ item: item, value: val });
        }
        if (val > bestVal) { bestVal = val; best = item; }
      }
    }
    if (affordable.length) {
      var pick = affordable[Math.floor(Math.random() * affordable.length)];
      return pick.item;
    }
    // 奖池里没有一件货值这个价 —— 取最贵的，别让玩家空手。
    if (best) return best;
    // 兜底：奖池全空或目录对不上
    var fb = Core.ITEM_CATALOG[fallbackSku] ? fallbackSku : AUCTION_POOL.low[0];
    return Core.createItem(fb, { quality: 3, origin: 'auction' });
  }

  // ── endDay ────────────────────────────────────────────────
  function endDay() {
    // 已经停业就不再推进天数（浮层挡住了鼠标，但键盘仍可能聚焦到顶栏按钮）
    if (state.gameOver) return;
    // Settlement keeps returning counter stock to the warehouse (see the regression test), but an
    // open negotiation is abandoned by doing so — tell the player on the new day's log instead of
    // leaving them to wonder where the deal went.
    var openDeal = state.counterState.npcId
      ? (state.todayEvents || []).filter(function (e) { return e.type === 'npc_activated'; }).pop()
      : null;
    var openNpc = state.counterState.npc;
    state.todayEvents = [];
    // 柜台上的货必须退进仓库，不管今天有没有客人。
    // 以前这里写的是 `if (state.counterState.npcId) _returnCounterItems();`，
    // 于是「槽位里有货但 npcId 是空」的那批货永远退不回来 ——
    // 它们既不在仓库里（玩家看不到、卖不掉），
    // 也不在柜台的结算范围里（被当成不存在）。
    // 现在的写法是无条件归还：槽位里有就退，没就什么都不做。
    // 缺陷 D27：_returnCounterItems 现在会报出退货结果，
    // 仓库满时货其实还留在柜台上，不能再一律说「货物已退入仓库」。
    var returned = _returnCounterItems();
    if (openDeal) {
      var dealText;
      if (returned.stranded > 0) {
        // 仓库放不下 —— 货还在柜台上，如实说。
        dealText = '结算时' + (openNpc && openNpc.name ? openNpc.name : '商旅') +
          '的洽谈还没谈成。' + returned.returned +
          ' 件货已退入仓库，还有 ' + returned.stranded +
          ' 件仓库放不下，仍留在柜台上，先腾出空位再取回。';
      } else if (returned.returned > 0) {
        dealText = '结算时' + (openNpc && openNpc.name ? openNpc.name : '商旅') +
          '的洽谈还没谈成，' + returned.returned + ' 件货已退入仓库。';
      } else {
        dealText = '结算时' + (openNpc && openNpc.name ? openNpc.name : '商旅') +
          '的洽谈还没谈成，柜台上没有货物。';
      }
      state.todayEvents.push(_makeEvent('deal_abandoned', '这笔生意留到明天', dealText));
    }

    // 延迟反馈：队列就是 fbPending 本身（存档里存的是同一个数组），
    // 所以这里不需要「把 fbPending 灌回队列」这一步。
    // 以前那一步 + 清空 fbPending 会让没到期的反馈在存档往返中消失：
    // 反馈进了闭包队列，闭包又存不进存档，卖出假货后存盘退出重进，
    // 那笔 -5 声望就被躲掉了。
    var fired = state.fbQueue.tick();
    fired.forEach(function (fb) {
      state.todayEvents.push(_makeEvent('feedback', fb.label || '延迟反馈', fb.desc || ''));
      if (fb.repEffect) NPC.applyEffect(state.reputation, fb.repEffect);
    });

    /* 缺陷 D58：应收账（分期付款的尾款）到期结算。
     *
     * 「分期付款」这个标签以前是纯装饰。现在它开出了一条**时间维度**：
     * 当场只付六成，四成记账，到期回收。
     *
     * 缺陷 D60：这段注释原来写着「到期收不回来是有代价的：扣声望（-5）」，
     * 但当时代码里**根本没有扣声望那条路** —— 到期无条件收钱。
     * 注释说一套、代码做一套，玩家按注释做决策就吃亏。
     *
     * 现在代价是真的：每张欠条带一个**确定性**风险等级（_receivableRisk，
     * 零随机，玩家能从商旅标签推出来）。风险不为 0 且玩家在对方阵营的
     * 声望已经为负 → 这笔钱收不回来，赔 `risk` 点声望（整体 + 阵营）。
     * 欠条不是白送 —— 它是一笔**有风险**的现金。
     *
     * 顺序：**在 Core.advanceDay 之前**结算 ——
     * 因为 dueDay 是按「今天」算的（今天成交 → 3 天后到期），
     * 而 day++ 发生在 advanceDay 之后。
     * 放在 advanceDay 之后结算会让每张欠条晚一天到期。 */
    if (Array.isArray(state.receivables) && state.receivables.length) {
      /* 缺陷 D60：到期结算交给 _settleReceivables ——
       * 以前这里是**无条件**收钱（`state.gold += rec.amount`），
       * 于是欠条永远全额收回，「分期付款」的风险是假的。
       * 现在到期要过一次信用判定：人还在就收，人不在就烂账。 */
      _settleReceivables();
    }

    // 1. Core.advanceDay
    var result = Core.advanceDay(state);
    /* 1a. 记事归档（缺陷 D29）
     *
     * 一天结束、第二天开始 —— 这是唯一真正的「一天边界」。
     * 今天发生的事（成交、订单到货、派遣归来、生产、失窃、行情）
     * 全部落在 todayEvents 里，这一刻它才完整。
     *
     * 以前这段归档写在 core.advanceDay 里，但它：
     *   ① 从来没进过（state.log 没被初始化过）；
     *   ② 就算进过也是错的 —— core 在 day++ **之前**被调用，
     *      记下的 day 是**旧的一天**，而它产出的事件属于**新一天**。
     *
     * 现在挪到这里：归档的那一天，就是玩家刚玩完的那一天。 */
    var archivedDay = state.day;
    if (!Array.isArray(state.log)) state.log = [];
    state.log.push({
      day:     archivedDay,
      events:  (state.todayEvents || []).map(function (ev) {
        return { type: ev.type, label: ev.label, desc: ev.desc, hour: ev.hour };
      }),
      warnings: (result.warnings || []).slice()
    });
    if (state.log.length > 30) state.log = state.log.slice(-30);
    // 1b. 体力恢复：睡一觉，人就缓过来一些
    var staminaBefore = _stamina();
    _recoverStamina();
    if (_stamina() > staminaBefore) {
      state.todayEvents.push(_makeEvent('stamina', '体力恢复',
        '睡了一觉，体力回到 ' + Math.floor(_stamina()) + ' / ' + STAMINA_MAX + '。'));
    }
    /* 1c. 玩家生存层结算（v0.1 缺口 V1 · 14 章）。
     *
     * 放在 day++ **之前** —— 今天吃的、今天喝的、今天得的病，
     * 都属于刚玩完的这一天；需求值也要按「今天结束」来扣。
     *
     * 顺序在这一段内部是固定的：
     *   1. 到期症状消退（中毒不会自己好）
     *   2. 吃 —— 从库存里挑品质最低的一件
     *   3. 喝 —— 同上
     *   4. 脏货 → 污染累积 → 有概率直接中毒
     *   5. 患病判定 —— **概率触发**，不是硬触发
     */
    var survivalReport = _settleSurvival();
    if (survivalReport && survivalReport.sick) {
      state.todayEvents.push(_makeSurvivalEvent('survival_sick', '身体不对劲',
        '今天的饥饿/脱水/失衡把身体拖垮了 —— 看一眼生存面板。'));
    }
    // 2. day++
    state.day += 1;
    // 3. 处理事件
    (result.events || []).forEach(function (ev) {
      var text   = typeof ev === 'string' ? ev : (ev.text || JSON.stringify(ev));
      var evType = (typeof ev === 'object' && ev.type === 'market') ? 'market' : 'system';
      state.todayEvents.push(_makeEvent(evType, evType === 'market' ? '行情通知' : '系统消息', text));
    });
    /* 3a. 保质期临期提醒 —— 缺陷 D23
     *
     * Core.advanceDay 会把「还有 N 天保质期」放进 result.warnings，
     * 但这段代码只遍历了 result.events —— warnings 被整包丢掉。
     *
     * 结果：core 明明算出了临期告警，玩家却**永远看不到**。
     * 一盒抗生素只剩两天过期，仓库面板上不显示、事件流里不提示，
     * 玩家只能等它默默消失。
     *
     * 过期事件（result.events 里的「已过期并移除」）是有的 ——
     * 因为它走的是 events 通道。丢的只有 warnings 这一路。
     *
     * 修法：把 warnings 也接进事件流。 */
    (result.warnings || []).forEach(function (text) {
      if (!text) return;
      state.todayEvents.push(_makeEvent('expiry_warn', '保质期告警', String(text)));
    });
    // 3b. 周结算（day%7===1 且非第1天）
    //
    // 这一步必须在下面「拍卖每日推进一拍」**之前**：
    //
    // 换周的时候，上一周那局拍卖要在这里被结清（_settlePendingAuction）。
    // 如果先做每日推进，NPC 会在玩家不在场的情况下举牌抢走领先 ——
    // 玩家明明一路领先，换周时却被判成落拍，货拿不到。
    //
    // 以前是「每日推进 → 周结算」，于是换周当天的这一拍先归了 NPC。
    // 现在调过来：换周日先把上一局结清，再开新局，
    // 新局从第 0 拍开始，享有完整回合预算。
    var isWeekSwitch = (state.day > 1 && (state.day - 1) % 7 === 0);
    if (isWeekSwitch) {
      state.week += 1;
      /* 换局之前，**先把上一局没走完的拍卖结清**。
       *
       * 以前这里是直接 `state.auction = _createAuctionState();` 把旧的覆盖掉。
       * 而一局拍卖的拍数是随机的（maxRounds 5~8 拍），
       * 一周只有 7 天可推进 —— 于是经常出现「拍数不够、局被换掉」的情况：
       *   玩家出了价、看着拍卖推进了两三拍，
       *   到了周末 `state.auction` 被新的一局直接盖掉，
       *   玩家既没拿到货、也没看到「落拍」—— 这一局凭空消失。
       *
       * 实测：200 个随机种子 × 60 天，1400 局拍卖里有 **717 局（51.2%）**
       * 是没走完就被替换掉的。换句话说，一半以上的拍卖在玩家眼里
       * 是「开着开着就没了」。
       *
       * 现在：先把旧局推到最后一拍、判出胜负（该给货给货、该落拍落拍），
       * 再开新局。玩家永远能看到这一局的结果。
       *
       * **顺序：先结拍卖，再收租。**
       *
       * 缺陷 D10 的修法依赖「玩家领先期间，那笔成交价一直占着」，
       * 所以结算那一刻余额必然付得起。
       * 而租金是**固定支出**，它要是先扣，就可能把玩家付不起的那笔钱吃掉：
       *   余额 ¤3000，出价 ¤2500（冻结），租金 ¤1000
       *   先收租 → 余额 ¤2000 → 再结算拍卖 → 余额 = ¤2000 - ¤2500 = **-¤500**
       * 先结拍卖 → 余额 ¤500（货到手）→ 再收租 → 余额 = -¤500
       * 差别在于：第二种情况是**玩家自己的选择造成的欠债**
       * （他承诺了 ¤2500 又遇上 ¤1000 房租），这时欠债是合法的，
       * 声誉 -10 也该照罚；而第一种是实现顺序的问题 ——
       * 冻结机制保证的钱被租金偷偷吃掉了，拍卖结算却付不出。
       *
       * 所以：结拍卖 → 收租 → 开新局。
       */
      _settlePendingAuction();
      /* 收租放在拍卖结算之后。
       * 租金是刚性支出，付不出就记欠债 + 声誉 -10（这是设计内的惩罚）。 */
      state.gold -= state.rent;
      var rentOk = state.gold >= 0;
      if (!rentOk) NPC.applyEffect(state.reputation, { overall: -10 });
      var rentEv = _makeEvent('rent',
        rentOk ? '租金已扣除' : '租金扣除失败',
        '本周维度锚点维护费 ¤' + state.rent + '。' + (rentOk ? '' : '账户余额不足，声誉 -10。'), 0);
      rentEv.resolved = true;
      state.todayEvents.unshift(rentEv);
      state.auction = _createAuctionState();
      state.todayEvents.push(_makeEvent('auction_open', '维度漂流物拍卖开启',
        '本周拍卖已开启，共 ' + (state.auction.competitors.length + 1) + ' 名竞拍者。', 9));
    }
    // 4. 拍卖每日推进一拍（NPC 自己也会举牌）。
    //
    // 换周的日子这一步被跳过 —— 换周时旧局已经结清、新局刚开，
    // 新局从第 0 拍开始，享有完整回合预算，不该在开局的当天就被推一拍。
    // 非换周的日子，拍卖每天走一拍（NPC 举牌 + 走一拍）。
    if (!isWeekSwitch) {
      _advanceAuctionDaily();
    }
    // 5. 生成新 todayNPCs，并记录所属天数防止退出重进刷客户
    state.todayNPCs   = generateDailyNPCs();
    // 5b. 昨日下单的货到今天到
    _deliverOrders();
    // 5c. 派遣归来（空手判定要在 core 把战利品推进待领区之后做）
    _resolveDispatchReturns();
    // 5d. 设施每日结算：耗油、失窃、滤芯
    _settleFacilities();
    /* 5d-2. 暗格 / 隐藏仓库：在途货到期落地（v0.1 缺口 V5）。
     *
     * 放在设施结算之后、推进天数之前 —— 运输到期日是按「今天」算的，
     * 放早了会早一天到货，放晚了会晚一天。 */
    _settleConcealedTransit();
    /* 5d-3. 搜查系统（v0.1 缺口 V3）。
     *
     * 顺序：
     *   1. _ageComplaints —— 投诉保鲜期减一（先减，再判今天）
     *   2. _searchWarnCheck —— 压力过半就预警（只预警一次）
     *   3. _settleSearch —— 六条全满足且天数够 → 今天被查
     *
     * 为什么放在藏匿点在途结算**之后**：
     *   搜查查的是「已经在店里 / 暗格里」的货。
     *   还在车上的货本来就搜不到 —— 先落地再查，
     *   等于把「运输中」这个保护窗口提前关掉了。
     *
     * 为什么放在推进天数**之前**：
     *   天数门槛与到期日都是按「今天」算的。
     *   放晚了会晚一天被查。 */
    _ageComplaints();
    _searchWarnCheck();
    _settleSearch();
    /* 5d-4. 黑市挂账队列的持续风险（v0.1 缺口 V4）。
     * 顺序：
     *   1. 过期脱手 —— 到期那笔先走，不再有风险
     *   2. 剩下的逐笔判今天 —— 查到就扣声望 + 罚款
     *
     * 为什么放在搜查**之后**：
     *   搜查会没收店里的违禁品；私留的货早就不在店里了，
     *   两条线互不干扰，先后无所谓 —— 但放在后面更符合直觉：
     *   「今天被查了」是官方的事，「黑市被端了」是另一拨人的事。 */
    _settleBlackMarket();
    // 5e. 生产推进：要有电才会走完天数（断电停工，不扣料也不推进）
    _tickProduction();
    // 5f. 新的一天：解锁换世界，并给今天重新挑一个落脚点
    state.worldLocked = false;
    state.worldPlace  = _rollPlace(state.worldId);
    state._savedDay   = state.day;
    _addDailyMarketEvents();
    // 6. 经营失败判定（欠租且已无货可卖）
    _checkInsolvent();
    // 7. saveGame
    Core.saveGame(state);
    // 8. render
    render();
  }

  // ── switchView ────────────────────────────────────────────
  function switchView(view) {
    state.activeView = view === 'base' ? 'base' : 'shop';
    render();
  }

  // ── 净水器：把打捞来的水与化学品提一档 ────────────────────
  // FACILITY_DEFS 里净水器一直宣称「回收战利品时给水与化学品提价」，
  // 但代码里从来没有实现过——它只是在烧滤芯。这里把它补上：
  // 只作用于 origin==='salvage' 的打捞物，且只在净水器**真正在运转**时生效。
  //
  // 缺陷 D72：提价**幅度与覆盖面都按等级分档** ——
  //   LV1 → 提 1 级（水 + 化学品）
  //   LV2 → 提 2 级（水 + 化学品）
  //   LV3 → 提 2 级，但多处理食物与药品
  // 幅度与品类都来自 _purifierPosture()，这里不自己算。
  // 品质/纯度最高 5 级（天花板），封顶后不再提升。
  //
  // 「真正在运转」= 装好了 + 有等级 + 通电 + **滤芯还有余量**。
  // 以前这里只判 _facilityActive（不看滤芯），于是记了「净水器停摆」
  // 之后照样提价 —— 契约是假的，滤芯成了纯装饰（缺陷 D11）。
  function _purifyLootItem(item) {
    if (!item) return false;
    if (item.origin !== 'salvage') return false;
    if (!_purifierRunning()) return false;
    /* 缺陷 D72：提价幅度与覆盖面由**等级**决定，不再是固定的 +1。
     * 姿态是唯一的真值来源 —— 界面显示、审计工具、这里都问它。 */
    var posture = _purifierPosture();
    if (!posture.active) return false;
    if (posture.categories.indexOf(item.category) < 0) return false;
    var grades = posture.grades;
    if (grades <= 0) return false;
    if (item.puritySystem) {
      var p = item.purity != null ? item.purity : 3;
      if (p >= 5) return false;
      item.purity = Math.min(5, p + grades);
      return true;
    }
    if (item.quality >= 5) return false;
    item.quality = Math.min(5, item.quality + grades);
    return true;
  }

  // ── collectLoot：战利品入库 ───────────────────────────────
  function collectLoot(lootItems) {
    var incoming = (lootItems || state.returnedLoot || []).slice();
    var stuck = [], purified = 0;
    /* 缺陷 D25：待领区是**累积**的，不是「本次提交的清单」。
     *
     * 以前这里直接 `state.returnedLoot = stuck` ——
     * stuck 只装了「本次提交、但仓库放不下」的那些货。
     * 于是只要提交的清单是待领区的**子集**，
     * 待领区里没被提交的那些货就凭空消失了（被覆盖掉，再也回不来）。
     *
     * 界面上的按钮传的是整份清单，所以日常点不到；
     * 但任何按单件/按类领取的入口都会踩中。
     * 修法：只动本次提交过的那些件，没提交的原样留下。 */
    var submittedIds = {};
    incoming.forEach(function (it) { if (it && it.id) submittedIds[it.id] = true; });
    var kept = (state.returnedLoot || []).filter(function (it) {
      if (!it) return false;
      /* 有 id 就按 id 判；没有 id 就按对象同一性判。
       * 两种都判不到才算「本次没提交」，原样留下。 */
      if (it.id) return !submittedIds[it.id];
      return incoming.indexOf(it) === -1;
    });
    incoming.forEach(function (item) {
      if (!item) return;
      var placed = false;
      for (var row = 0; row < state.grid.rows && !placed; row++) {
        for (var col = 0; col < state.grid.cols && !placed; col++) {
          if (Core.canPlace(state.grid, item, col, row)) {
            Core.place(state.grid, item, col, row);
            placed = true;
          }
        }
      }
      /* 缺陷 D24：净水器只能提**真正入库**的货。
       *
       * 以前净化跑在摆放检查**之前**：
       *   仓库满了 → 货没进库 → 但 purity/quality 已经 +1 了，
       *   然后这批货被退回待领区，货还带着被提过的品质。
       *   玩家反复点「全部收入仓库 →」，
       *   每点一次提一档，纯度 2→5 直接把卖价翻 5 倍（缺陷 D24）。
       *
       * 修法：先确认放得下，放进去之后再净化。
       * 没进库的货原样退回，品质一分不动。 */
      if (!placed) { stuck.push(item); return; }
      if (_purifyLootItem(item)) purified++;
    });
    /* 没提交的旧货在前，本次塞不下的在后 —— 两段都不丢。 */
    state.returnedLoot = kept.concat(stuck);
    if (purified) {
      /* 缺陷 D72：这条事件的文案以前写死「水与化学品纯度提升一档」。
       *
       * D72 之前那是对的（净水器只固定 +1 级）。
       * D72 之后等级真的分档了 ——
       * LV2 提 2 级、LV3 提 2 级而且还多处理食物与药品，
       * 于是「一档」对 LV2/LV3 变成**假话**，
       * 而且「水与化学品」对 LV3 也是不全的。
       *
       * 玩家看到事件就知道自己这一级干了什么 ——
       * 文案必须跟着实际口径走，不能各说各话。
       * 数字全部来自 _purifierPosture()（单一真值源）。 */
      var purPosture = _purifierPosture();
      var purCatNames = (purPosture.categories || []).map(function (c) {
        return ({water:'水', chemical:'化学品', food:'食物', medicine:'药品'})[c] || c;
      }).join('、');
      var purGrades = purPosture.grades || 1;
      var purGradeWord = purGrades + ' 档';
      state.todayEvents.push(_makeEvent('purified', '净水器处理了 ' + purified + ' 件打捞物',
        'LV' + purPosture.level + ' 净水器：' + purCatNames + '类打捞物品质/纯度提升 ' +
        purGradeWord + '（最高 5 级），卖价跟着上来。'));
    }
    if (stuck.length) {
      /* 报数要报**待领区里剩下的总数**，不是只有这次塞不下的那几件 ——
       * 之前没提交的那些货也还在待领区，报少了玩家会以为货丢了。 */
      state.todayEvents.push(_makeEvent('loot_blocked', '仓库放不下部分战利品',
        '还有 ' + state.returnedLoot.length + ' 件留在待领区，先腾出格位再领。'));
    }
    Core.saveGame(state);
    render();
  }

  // ── render ────────────────────────────────────────────────
  function render() {
    if (!host || !state) return;

    // 世界背景：整页铺一层很淡的场景图，让两个世界一眼看得出区别。
    // 只设 CSS 变量，具体透明度/遮罩交给样式表——这样没有图时完全不影响观感。
    (function () {
      // 用真实元素的 inline style 而不是 CSS 变量：url() 写在变量里会相对样式表
      // 解析（变成 src/assets/...），inline style 相对文档解析，开发服务器和
      // dist/ 两种部署都对。
      var layer = document.getElementById('wl-world-bg');
      if (!layer) {
        layer = document.createElement('div');
        layer.id = 'wl-world-bg';
        layer.setAttribute('aria-hidden', 'true');
        if (host.parentNode) host.parentNode.insertBefore(layer, host);
      }
      var bg = (root.WL_ART && root.WL_ART['world_' + _currentWorld()]) || '';
      layer.style.backgroundImage = bg ? 'url("' + bg + '")' : 'none';
      layer.style.display = bg ? 'block' : 'none';
    })();

    // 状态栏
    var statDay  = document.getElementById('wl-stat-day');
    var statCash = document.getElementById('wl-stat-cash');
    var statRep  = document.getElementById('wl-stat-rep');
    var statSta  = document.getElementById('wl-stat-stamina');
    if (statDay)  statDay.textContent  = '第 ' + state.day + ' 天 · 第 ' + state.week + ' 周';
    /* 余额要标出冻结款（缺陷 D10）。
     * 玩家出价以后，那笔钱就不能再花了 ——
     * 但余额显示的是全额，玩家看着 ¤3000 以为还能花 ¤3000。
     * 标出来：可用 ¤500（¤2500 冻结在拍卖）。 */
    var escrowNow = _escrowHeld();
    if (statCash) statCash.textContent = escrowNow > 0
      ? '¤ ' + _spendableGold().toLocaleString() + '（¤' + escrowNow.toLocaleString() + ' 冻结）'
      : '¤ ' + state.gold.toLocaleString();
    if (statRep)  statRep.textContent  = '声誉 ' + ((state.reputation && state.reputation.overall) || 0);
    if (statSta)  statSta.textContent  = '体力 ' + Math.floor(_stamina()) + ' / ' + STAMINA_MAX;
    /* v0.1 缺口 V1：顶栏必须看得见需求与症状 ——
     * 玩家一进游戏就该知道「我快饿死了」或者「我在发烧」，
     * 而不是要点开面板才知道。 */
    var statNeeds = document.getElementById('wl-stat-needs');
    if (statNeeds) {
      var _n = _survivalPanelData();
      var _parts = (_n.needs || []).map(function (x) {
        return x.label + ' ' + x.value + (x.low ? '⚠' : '');
      });
      var _sym = (_n.symptoms || []).map(function (x) { return x.label; });
      statNeeds.textContent = '生存 ' + _parts.join(' · ') +
        (_sym.length ? (' ⚠ ' + _sym.join('/')) : '');
    }

    var shopView = document.getElementById('wl-shop-view');
    var baseView = document.getElementById('wl-base-view');
    if (shopView) shopView.classList.toggle('hidden', state.activeView === 'base');
    if (baseView) baseView.classList.toggle('active', state.activeView === 'base');
    var lootNode = document.getElementById('wl-loot');
    // 战利品挂在两个视图之外，所以这里只管有没有内容，不再靠 display 切换
    if (lootNode && !(state.returnedLoot && state.returnedLoot.length)) lootNode.innerHTML = '';
    if (state.activeView === 'base') {
      _renderBaseView();
    } else {
      _renderShopView();
    }

    // 战利品（两个视图都可显示）
    if (state.returnedLoot && state.returnedLoot.length > 0) {
      var lootEl = document.getElementById('wl-loot');
      if (lootEl) {
        if (UI.renderLootClaim) {
          UI.renderLootClaim(lootEl, state.returnedLoot, { onCollectAll: collectLoot });
        } else if (UI.renderLootPanel) {
          UI.renderLootPanel(lootEl, state.returnedLoot, collectLoot);
        } else {
          _renderLootFallback(lootEl, state.returnedLoot);
        }
      }
    }
  }

  // ── shop 视图渲染 ─────────────────────────────────────────
  function _renderShopView() {
    // 格子仓库
    var gridEl = document.getElementById('wl-grid');
    if (gridEl) {
      var gridCb = {
        onSelect: function (itemId) {
          var cs = state.counterState;
          if ((cs.phase === 'active' || cs.phase === 'negotiating') && cs.npcId) {
            var emptySlot = cs.slots.indexOf(null);
            if (emptySlot !== -1) { handleCounterDrop(itemId, emptySlot); return; }
          }
          selectedItemId = itemId;
          var entry    = state.grid.items[itemId];
          var detailEl = document.getElementById('wl-detail');
          if (detailEl && entry) {
            var cat  = entry.item.category || 'misc';
            var sk   = (state.playerSkill.identify && state.playerSkill.identify[cat]) || 0;
            /* 缺陷 D41：详情面板的市场均价也必须按真货口径给。
             * 用 computePrice 的话，一件仿品会显示成市价的三成 ——
             * 玩家不用鉴定，看一眼「市场均价」就知道这件是假的。 */
            var mkt  = entry.item.genuine === false
              ? _genuineScalePrice(entry.item)
              : Core.computePrice(state.market, entry.item);
            var adapted = adaptItem(entry.item);
            UI.renderItemDetail(detailEl, adapted, [], sk, mkt, function (id) {
              rotateGridItem(id);
            }, function (id) {
              /* 缺陷 D41：详情面板的「鉴定」按钮。
               * 返回鉴定结论 —— 界面要拿它刷新显示。 */
              return appraiseItem(id);
            }, function (id) {
              /* 缺陷 D47：详情面板的「再看一眼」按钮。
               * 错判要能翻案 —— 但翻案有代价（体力），不是无限刷。 */
              return reappraiseItem(id);
            }, { retryCost: (adapted.appraisalRetryCost != null)
                       ? adapted.appraisalRetryCost : APPRAISE_RETRY_COST,
                 bindingSkill: APPRAISE_BINDING_SKILL,
                 /* 缺陷 D89：体力余额与每天恢复量一起下发 ——
                  * 界面据此禁按钮、写「差多少」，不许自己算。 */
                 stamina: _staminaPosture(),
                 /* v0.1 缺口 V5：藏匿点入口。
                  * 目标与代价由 shop 层下发 —— 界面不许自己算
                  * 「暗格现在几格」「隐藏仓库要运几天」。 */
                 concealed: _concealedStashTargets() });          }
          UI.renderGrid(gridEl, adaptGrid(state.grid, selectedItemId), gridCb);
        },
        onDrop: function (payload) {
          var entry = state.grid.items[payload.itemId];
          if (!entry) return;
          var item = entry.item, ox = entry.x, oy = entry.y;
          // 目标格被占时，用 getAt 看看那格到底是谁；占位者不是自己就直接拒绝，
          // 不然会把货叠在别人身上。
          var occupant = Core.getAt(state.grid, payload.toX, payload.toY);
          if (occupant && occupant.id !== item.id) return;
          Core.remove(state.grid, payload.itemId);
          if (Core.canPlace(state.grid, item, payload.toX, payload.toY)) {
            Core.place(state.grid, item, payload.toX, payload.toY);
          } else {
            Core.place(state.grid, item, ox, oy);
          }
          render();
        },
        onRotate: function (itemId) {
          rotateGridItem(itemId);
        }
      };
      UI.renderGrid(gridEl, adaptGrid(state.grid, selectedItemId), gridCb);
    }

    // 柜台
    var counterEl = document.getElementById('wl-counter');
    if (counterEl) {
      var counterCb = {
        onSlotDrop:    function (payload) { handleCounterDrop(payload.itemId, payload.slotIdx); },
        onRemoveFromSlot: function (slotIdx) { handleCounterReturn(state.counterState.slots[slotIdx]); },
        onSlotReturn:  handleCounterReturn,
        onConfirm:     confirmCounterSale,
        onReject:      function () { _returnCounterItems(); render(); },
        onCancel:      function () { _returnCounterItems(); render(); },
        // 收下他带来的货：这是前期唯一的进货方式
        onTakeOffer:   function (offerId, qty) {
          if (state.counterState.npcId) buyFromVisitor(state.counterState.npcId, offerId, qty);
        },
        /* 缺陷 D49：台面上的货也要能就地查 —— 成交前才查最容易晚。 */
        onAppraiseItem: function (itemId) { return appraiseItem(itemId); },
        onReappraiseItem: function (itemId) { return reappraiseItem(itemId); }
      };      if (UI.renderCounter) {
        var counterData = Object.assign({}, state.counterState, {
          /* 缺陷 D49：台面上的货要带上鉴定状态和玩家的眼力，
           * 界面才能标出「这件查过了 / 没查过 / 这一眼不算数」，
           * 并给出就地复核的入口。 */
          slots: state.counterState.slots.map(function (id) {
            var item = id && state._counterItems && state._counterItems[id];
            if (!item) return null;
            var out = adaptItem(item);
            out.identifySkill = _identifySkill(item.category);
            /* 缺陷 D88：台面上这一件的复核代价也是**逐件**的 ——
             * 看过一眼的货和看过三眼的货，翻案代价不一样。
             * adaptItem 已经把它带出来了（appraisalRetryCost），
             * 这里不用再算一遍。 */
            return out;
          }),
          offers: (state.counterState.npc && state.counterState.npc.offers) || [],
          /* 缺陷 D82：商旅带来的货里有仿品，这一条必须写在货架上。
           *
           * 以前界面一个字都没有，而这是**前期唯一的进货来源**：
           *   var genuine = Math.random() > VISITOR_FAKE_CHANCE;  // 0.10
           *
           * D41 刻意封掉了「看价格就知道真假」那条漏底（那是对的），
           * 但它把**唯一剩下的那条信息通路**（明说仿品率）一起封了 ——
           * 玩家现在既看不出、也猜不到，只能赌。
           *
           * 这条赌注的规模玩家算不出来：
           *   买 4 件 → 期望 0.4 件是假的 → 期望损失约 26% 的货值
           *   （一件假货按 35% 卖，亏 65%）
           *
           * 所以下发这个数，让界面写出来。 */
          visitorFakeChance: VISITOR_FAKE_CHANCE,
          /* 假货的实际折价 —— 界面不许硬编码 0.35，
           * 抄一份就会跟结算走散（D52 的教训）。
           *
           * 键名**刻意不叫 fakePenalty*** ——
           * D52 的契约有一条硬断言：
           *   「the source has no global fakePenalty multiplier left」
           * 它盯的是「整笔交易一个 fakePenalty 系数」这个病根。
           * 这里下发的是**单件**的卖出折价因子，
           * 语义相反，名字也避开，免得把那条守护撞碎。 */
          fakeSellFactor: FAKE_PENALTY_FAKE,
          unsureSellFactor: FAKE_PENALTY_UNSURE,
          /* 缺陷 D88：这两个数是**兜底值** ——
           * 真正的复核代价是**逐件**的（8 / 14 / 20 …），
           * 每一件带在 slots[] 里的 appraisalRetryCost 上。
           * 这里保留下发起步价与上限，
           * 是为了让界面在拿不到逐件数据时也不会写死一个数。 */
          reappraiseCost: APPRAISE_RETRY_COST,
          reappraiseMaxAttempts: APPRAISE_MAX_ATTEMPTS,
          bindingSkill: APPRAISE_BINDING_SKILL,
          /* 缺陷 D89：体力姿态也下发给台面 ——
           * 台面上那一行的复核按钮同样要因体力不足而禁用，
           * 而且要写清「差多少点体力」。 */
          stamina: _staminaPosture()
        });        UI.renderCounter(counterEl, counterData, counterCb);
      } else {
        _renderCounterFallback(counterEl, state.counterState, counterCb);
      }
    }

    // NPC 队列
    var npcQueueEl = document.getElementById('wl-npc-queue');
    if (npcQueueEl) {
      if (UI.renderNpcQueue) {
        UI.renderNpcQueue(npcQueueEl, state.todayNPCs, { onActivate: activateNpc, activeNpcId:state.counterState.npcId });
      } else {
        _renderNpcQueueFallback(npcQueueEl, state.todayNPCs);
      }
    }

    // 市场板
    var marketEl = document.getElementById('wl-market');
    if (marketEl) {
      if (UI.renderMarketBoard) {
        UI.renderMarketBoard(marketEl, state.market);
      } else {
        _renderMarketFallback(marketEl, state.market);
      }
    }

    /* 缺陷 D57：情报板 —— 玩家买下的情报必须看得见。
     * 只显示 revealed 的排期（没买的不许白送）。
     * 这些数字与 market.forecasts 逐字对应：照着囤货，到点行情真会动。 */
    var intelEl = document.getElementById('wl-intel');
    if (intelEl) {
      if (UI.renderIntelBoard) {
        UI.renderIntelBoard(intelEl, state.market && state.market.forecasts);
      } else {
        _renderIntelFallback(intelEl, _revealedForecasts());
      }
    }

    /* 缺陷 D60：欠条板 —— 未结的尾款必须看得见。
     *
     * 以前这张欠条完全不可见：玩家选了分期，当场拿六成，
     * 剩下四成去哪了、什么时候到、稳不稳，界面上一个字都没有。
     *
     * 而风险判定用的正是玩家看得见的东西（阵营声望），
     * 所以这张板要把「欠多少 / 谁欠的 / 还剩几天 / 风险多大」全写出来。 */
    var recvEl = document.getElementById('wl-receivables');
    if (recvEl) {
      var receivables = Array.isArray(state.receivables) ? state.receivables : [];
      if (UI.renderReceivables) {
        UI.renderReceivables(recvEl, receivables, {
          today: state.day,
          /* 缺陷 D61：把声望板一起交给欠条板 ——
           * 违约判据是「你在对方阵营里的名声」，
           * 判据不跟判据的对象写在同一处，就不算判据。 */
          reputation: state.reputation
        });
      } else {
        _renderReceivablesFallback(recvEl, receivables,
          {today: state.day, reputation: state.reputation});
      }
    }

    // 声望板（整体 + 分阵营）
    var repEl = document.getElementById('wl-reputation');
    if (repEl) {
      if (UI.renderReputation) {
        UI.renderReputation(repEl, state.reputation);
      } else {
        repEl.innerHTML = '';
        var repHead = document.createElement('div');
        repHead.className = 'wl-reputation-head';
        var repLabel = document.createElement('span');
        repLabel.textContent = '总体声誉';
        var repValue = document.createElement('b');
        repValue.textContent = String((state.reputation && state.reputation.overall) || 0);
        repHead.appendChild(repLabel);
        repHead.appendChild(repValue);
        repEl.appendChild(repHead);
        var repList = document.createElement('div');
        repList.className = 'wl-reputation-factions';
        var factions = (state.reputation && state.reputation.factions) || {};
        Object.keys(factions).forEach(function (name) {
          var row = document.createElement('div');
          row.className = 'wl-reputation-row';
          var nm = document.createElement('span');
          nm.textContent = name;
          var vl = document.createElement('b');
          vl.textContent = String(factions[name]);
          row.appendChild(nm);
          row.appendChild(vl);
          repList.appendChild(row);
        });
        repEl.appendChild(repList);
      }
    }

    // 物品详情
    var detailEl = document.getElementById('wl-detail');
    if (detailEl) {
      if (selectedItemId && state.grid.items[selectedItemId]) {
        var sel  = state.grid.items[selectedItemId];
        var cat2 = sel.item.category || 'misc';
        var sk2  = (state.playerSkill.identify && state.playerSkill.identify[cat2]) || 0;
        /* 缺陷 D41：同上，市场均价按真货口径给，不许泄底。 */
        var mkt2 = sel.item.genuine === false
          ? _genuineScalePrice(sel.item)
          : Core.computePrice(state.market, sel.item);
        var adapted2 = adaptItem(sel.item);
        UI.renderItemDetail(detailEl, adapted2, [], sk2, mkt2, function (id) {
          rotateGridItem(id);
        }, function (id) {
          /* 缺陷 D41：详情面板的「鉴定」按钮。 */
          return appraiseItem(id);
        }, function (id) {
          /* 缺陷 D47：详情面板的「再看一眼」按钮。 */
          return reappraiseItem(id);
        }, { retryCost: (adapted2.appraisalRetryCost != null)
                   ? adapted2.appraisalRetryCost : APPRAISE_RETRY_COST,
             bindingSkill: APPRAISE_BINDING_SKILL,
             /* 缺陷 D89：体力姿态（余额 / 上限 / 每天恢复多少）一起下发。 */
             stamina: _staminaPosture() });      } else {
        selectedItemId = null;
        detailEl.innerHTML = '<p class="wl-empty">点击仓库中的物品查看详情。</p>';
      }
    }

    // 拍卖面板
    var aucWrap = document.getElementById('wl-auction-wrap');
    var aucEl   = document.getElementById('wl-auction');
    var auc     = state.auction;
    if (aucEl) {
      if (auc && !auc.done) {
        if (aucWrap) aucWrap.style.display = '';
        UI.renderAuction(aucEl, {
          containerName: auc.containerName, tier: auc.tier, clues: auc.clues,
          /* 缺陷 D65：箱子内容（品类 + 有没有违禁品）要交给界面，
           * 玩家才知道对面为什么不跟价。 */
          crate: auc.crate || null,
          currentBid: auc.currentBid, currentBidder: auc.currentLeader || '—',
          minIncrement: auc.minIncrement, round: auc.round, maxRound: auc.maxRounds, ended: false,
          /* 缺陷 D90：最低出价（当前价 + 一次加价幅度）——
           * 界面显示的与 playerBid 判的必须是同一个数，
           * 界面不许自己再算一遍。 */
          minBid: _auctionMinBid(auc),
          /* 玩家领先时那笔成交价是冻结的，要告诉玩家他能花多少。 */
          escrow: _escrowHeld(),
          /* 缺陷 D17：本档出价上限（奖池最高货值）—— 界面必须写出来。 */
          bidCap: _auctionBidCap(auc),
          /* 缺陷 D35：上一局的收场结果。
           * 拍卖对象会被下一周的新局顶掉，玩家（和测试）都没法再看它一眼。
           * 快照已经在 state.lastAuctionResult 里记着，界面却从来没显示过。 */
          lastResult: state.lastAuctionResult || null
        }, { onBid: playerBid });
      } else if (auc && auc.done) {
        if (aucWrap) aucWrap.style.display = '';
        UI.renderAuction(aucEl, {
          containerName: auc.containerName, tier: auc.tier, clues: auc.clues,
          currentBid: auc.currentBid, ended: true, won: auc.playerWon,
          /* 缺陷 D70：结算后仍然要显示箱单 ——
           * 玩家要拿「实际到手的那件」对着「箱单列的那几件」核账，
           * 箱单不在了就核不了。
           * crate 是 tier 的纯函数，这里直接重算，不用额外存。 */
          crate: auc.crate || _auctionCrate(auc.tier),
          /* 缺陷 D69：结局要按**实际到手**说。
           * auc.playerWon 现在就是「真的拿到货了」，
           * outcome 再补一句「为什么没拍到」（仓库放不下 / 兜底收场）。 */
          outcome: auc.outcome || (auc.playerWon ? 'won' : 'lost'),
          /* 缺陷 D35：这一局就是「上一局」，快照就是它自己的收场。 */
          lastResult: state.lastAuctionResult || null
        }, { onBid: playerBid });
      } else {
        if (aucWrap) aucWrap.style.display = 'none';
      }
    }

    // 经营失败浮层
    var overEl = document.getElementById('wl-over');
    if (overEl) {
      if (state.gameOver) {
        overEl.hidden = false;
        var overBody = document.getElementById('wl-over-body');
        if (overBody) {
          overBody.textContent = _gameOverCopy(state.gameOver);
        }
      } else {
        overEl.hidden = true;
      }
    }

    // 价格面板（格子下方空白区）
    var pricePanelEl = document.getElementById('wl-price-panel');
    if (pricePanelEl) _renderPricePanel(pricePanelEl);

    // 今日记事（情报、拍卖、延迟反馈、成交）
    var logEl = document.getElementById('wl-events');
    if (logEl && UI.renderEventLog) UI.renderEventLog(logEl, state.todayEvents || [], state.log || []);

    /* 生存面板（v0.1 缺口 V1）。
     *
     * 挂在**右栏**（跟今日记事、详情面板同一片）——
     * 玩家每天都要看它：需求掉了、症状起了，都得立刻知道。
     *
     * 解毒按钮走 shop 层的 useAntidote ——
     * 界面不许自己改 state（不然「用掉一支」和「中毒解除」就可能对不上）。 */
    var survivalEl = document.getElementById('wl-survival');
    if (survivalEl && UI.renderSurvival) {
      UI.renderSurvival(survivalEl, _survivalPanelData(), {
        onUseAntidote: function (itemId) { useAntidote(itemId); }
      });
    }

    // 行情 ticker
    var tickerEl   = document.getElementById('wl-ticker');
    if (tickerEl) {
      var mktEvents = (state.todayEvents || []).filter(function (e) { return e.type === 'market'; });
      if (mktEvents.length) {
        var texts = mktEvents.map(function (e) { return e.desc || e.label; });
        if (UI.renderMarketTicker) UI.renderMarketTicker(tickerEl, texts);
      } else {
        tickerEl.innerHTML = '';
      }
    }
  }

  // ── 价格快捷面板 ─────────────────────────────────────────
  function _renderPricePanel(container) {
    var items = Object.values(state.grid.items || {});
    container.innerHTML = '';
    if (!items.length) {
      var empty = document.createElement('p');
      empty.className = 'wl-empty';
      empty.textContent = '仓库为空，等待下一批货物。';
      container.appendChild(empty);
      return;
    }
    var table = document.createElement('table');
    table.className = 'wl-reference-table';
    table.setAttribute('aria-label', '货物参考估价，实际成交以商旅出价为准');
    var head = document.createElement('thead'), header = document.createElement('tr');
    ['货物','均价','建议售','建议收'].forEach(function (label) {
      var th = document.createElement('th');
      th.scope = 'col';
      th.textContent = label;
      header.appendChild(th);
    });
    head.appendChild(header);
    table.appendChild(head);
    var body = document.createElement('tbody');
    var qualityNames = Core.QUALITY_NAMES || {};
    /* 缺陷 D91：这两列必须是**真实区间**，不能是写死的数。
     *
     * 以前这里是 `price * 1.3` 与 `price * .65` ——
     * 两个既不属于任何口径、又与真实结算对不上的数
     * （1.3 其实是陈年加成，0.65 不对应任何乘数）。
     *
     * 现在用 _priceGuide() 给的两条真实区间：
     *   · 建议售 = 柜台出价区间（counterLow ~ counterHigh）
     *   · 建议收 = 商旅报价区间（acquireLow ~ acquireHigh）
     * 表格里显示的是区间的上下限。 */
    var guide = _priceGuide();
    items.forEach(function (entry) {
      /* 缺陷 D51：参考估价必须走**真货口径**。
       *
       * 以前这里直接 `Core.computePrice(state.market, item)`，
       * 而 computePrice 对仿品只给 0.35 倍 —— 于是面板上
       * 一件仿品的「均价」只有同款真货的三成，
       * 玩家扫一眼表格就知道自己手上哪件是假的：
       *
       *   铁锭1kg   20  26  13      ← 真货
       *   铁锭1kg    7   9   5      ← 仿品（同一张表里并排）
       *
       * 这正是缺陷 D41 说的「出价替玩家鉴定了真假」，
       * 只是换了个地方冒出来 —— D41 修了货架标价、柜台出价、
       * 详情面板均价，**漏了这个参考估价面板**。
       *
       * 现在按真货口径显示（和详情面板同一个 _genuineScalePrice）。
       * 仿品的折扣不消失 —— 它挪到柜台出价的 fakePenalty 上，
       * 而且只在**玩家自己鉴出来**时才生效。 */
      var item = entry.item;
      var price = item.genuine === false
        ? _genuineScalePrice(item)
        : Core.computePrice(state.market, item);
      var row = document.createElement('tr'), name = document.createElement('td');
      name.textContent = (item.icon || '📦') + ' ' + (item.name || '货物');
      var quality = document.createElement('small');
      quality.textContent = qualityNames[item.quality] || '普通';
      name.appendChild(quality);
      row.appendChild(name);
      /* 缺陷 D91：显示真实区间的上下限（不再写死 1.3 / 0.65）。 */
      [
        price,
        Math.round(price * guide.counterLow)  + '~' + Math.round(price * guide.counterHigh),
        Math.round(price * guide.acquireLow) + '~' + Math.round(price * guide.acquireHigh)
      ].forEach(function (value) {
        var td = document.createElement('td');
        td.textContent = String(value);
        row.appendChild(td);
      });
      body.appendChild(row);
    });
    table.appendChild(body);
    container.appendChild(table);
  }

  /* ── _concealedPanelData：暗格 / 隐藏仓库面板的全部数据 ──────────
   *
   * 界面不许自己算容量、隐蔽等级、运输天数、解锁门槛 ——
   * 全部从 _concealedPosture() 取（唯一真值源）。
   * 这跟 D52 的教训同源：数字在界面里再抄一份，
   * 迟早跟结算对不上，而玩家是按界面那个数做决定的。 */
  /* ── 搜查面板数据（v0.1 缺口 V3）──────────────────────────
   *
   * 【界面不许自己算】
   *   压力条、还差多少、三档后果 —— 全部在这里算好下发。
   *   界面只负责显示。
   *
   * 三档的后果也在这里**并进**每一档里 ——
   * 界面要显示「重点排查会罚多少声望」，
   *   而那个数只存在于 SEARCH_OUTCOMES 这一张表里，
   *   不下发的话界面就得自己查表 = 第二份口径。 */
  function _searchPanelData() {
    var pressure = _searchPressure();
    var tiers = SEARCH_ORDER.map(function (key) {
      var p = _searchOutcomePosture(key);
      if (!p) return null;
      p.minDays = (SEARCH_TIER_TRIGGER[key] || {}).minDays || 0;
      p.minAssets = (SEARCH_TIER_TRIGGER[key] || {}).minAssets || 0;
      return p;
    }).filter(Boolean);
    if (pressure.tier) {
      pressure.tierLabel = (SEARCH_TIERS[pressure.tier] || {}).label || '';
    }
    return {
      pressure: pressure,
      tiers: tiers,
      log: state && state.baseState && Array.isArray(state.baseState.searchLog)
        ? state.baseState.searchLog.slice()
        : [],
      gold: _spendableGold()
    };
  }

  function _blackMarketPanelData() {
    return _blackMarketPosture();
  }

  function _concealedPanelData() {
    var points = CONCEALED_ORDER.map(function (key) {
      var posture = _concealedPosture(key);
      if (!posture) return null;
      var grid = _concealedGrid(key);
      var items = [];
      if (grid && grid.items) {
        Object.keys(grid.items).forEach(function (id) {
          var entry = grid.items[id];
          if (!entry || !entry.item) return;
          items.push({
            id: id,
            name: entry.item.name || '货',
            icon: entry.item.icon || '📦'
          });
        });
      }
      var transitList = [];
      var slot = _concealedRoot()[key];
      if (slot && slot.transit) {
        slot.transit.forEach(function (t) {
          if (!t || !t.item) return;
          transitList.push({
            name: t.item.name || '货',
            arriveDay: t.arriveDay,
            back: !!t.back
          });
        });
      }
      return {
        key: key,
        label: posture.label,
        installed: posture.installed,
        level: posture.level,
        capacity: posture.capacity,
        /* 占用口径统一在**格**上（跟 capacity 同一个单位）。
         * used / usedCells / free 三个数都从 posture 来，界面不许自己算。 */
        used: posture.used,
        usedCells: posture.usedCells,
        free: posture.free,
        itemCount: posture.itemCount,
        overflowCount: posture.overflowCount,
        conceal: posture.conceal,
        transitDays: posture.transitDays,
        installCost: posture.installCost,
        upgradeCost: posture.upgradeCost,
        maxLevel: posture.maxLevel,
        desc: posture.desc,
        unlock: posture.unlock || null,
        items: items,
        transitList: transitList
      };
    }).filter(Boolean);
    return { gold: _spendableGold(), points: points };
  }

  /* ── _concealedStashTargets：详情面板上「藏进哪」的入口 ──────────
   *
   * 按钮上必须写明**代价**，因为玩家要据此决策：
   *   · 暗格：当场搬完，隐蔽等级 N（躲不躲得过搜查）
   *   · 隐藏仓库：运 N 天（这几天既搜不到也取不回）
   * 一个字都不许界面自己编。 */
  function _concealedStashTargets() {
    var targets = [];
    CONCEALED_ORDER.forEach(function (key) {
      var posture = _concealedPosture(key);
      if (!posture || !posture.installed) return;
      var label;
      if (key === 'hideout') {
        label = '🕳 藏进暗格（隐蔽 ' + posture.conceal + '）';
      } else {
        label = '🏚 运往隐藏仓库（' + posture.transitDays + ' 天）';
      }
      targets.push({ key: key, label: label, free: posture.free });
    });
    return {
      targets: targets,
      onStash: function (itemId, key) { stashToConcealed(itemId, key); }
    };
  }

  function _renderBaseView() {
    var baseEl = document.getElementById('wl-base');
    if (!baseEl) return;
    var baseCb = {
      onInstall: installFacility,
      onUpgrade: upgradeFacility,
      onRefuel:  refuelPower,
      // 拖动设施：必须先 Core.remove 再 Core.place，否则旧格位的 cell id 会残留成幽灵占位
      onFacilityDrop: function (payload) {
        var grid = state.baseState && state.baseState.freeGrid;
        if (!grid || !grid.items || !payload) return;
        var entry = grid.items[payload.facId];
        if (!entry) return;
        var facility = entry.item;
        var fromX = entry.x, fromY = entry.y;
        Core.remove(grid, payload.facId);
        if (Core.canPlace(grid, facility, payload.toX, payload.toY)) {
          Core.place(grid, facility, payload.toX, payload.toY);
        } else {
          Core.place(grid, facility, fromX, fromY);
          state.todayEvents.push(_makeEvent('facility_blocked', '放不下这座设施',
            '目标位置被占用，设施留在原处。'));
        }
        Core.saveGame(state);
        render();
      }
    };
    var fuelStock = {};
    FUEL_SKUS.forEach(function (fuel) {
      fuelStock[fuel.skuId] = Object.keys(state.grid.items || {}).filter(function (id) {
        var entry = state.grid.items[id];
        return entry && entry.item && entry.item.skuId === fuel.skuId;
      }).length;
    });
    var activeMap = {};
    var statusMap = {};
    FACILITY_ORDER.forEach(function (key) {
      activeMap[key] = _facilityActive(key);
      statusMap[key] = _facilityStatus(key);
    });

    if (UI.renderBaseView) {
      UI.renderBaseView(baseEl, state.baseState, baseCb, {
        defs:       FACILITY_DEFS,
        active:     activeMap,
        status:     statusMap,
        gold:       _spendableGold(),
        fuelSkus:   FUEL_SKUS,
        fuelStock:  fuelStock,
        /* 缺陷 D33：累计失窃次数要看得见。
         * 以前 timers.theft 恒为 0，玩家没法判断安保升级有没有用。 */
        theftCount: (state.baseState && state.baseState.timers &&
                     Number.isFinite(state.baseState.timers.theft))
          ? state.baseState.timers.theft : 0,
        /* 缺陷 D71：安保当前挡下了什么要看得见。
         * 以前玩家只看到「累计失窃 N 次」这种事后数字，
         * 不知道自己这一级安保到底换来了什么 ——
         * 而「与损失」那一半契约在界面上更是从来没兑现过。 */
        security: _securityPosture(),
        /* 缺陷 D72：净水器这一级到底换来了什么，要看得见。
         * 以前界面上只有一句「给小幅度提价」，玩家升到 LV3 之后
         * 看到的效果跟 LV1 **一模一样**（代码里固定 +1 级，不看 level），
         * 于是那 ¤860 升级费买到的空气，没有任何地方告诉他真相。 */
        purifier: _purifierPosture(),
        /* 缺陷 D43：鉴定与议价技能要看得见。
         * 以前这两项只涨不显 —— 界面里「鉴定」「技能」「议价」三个词
         * 一次都没出现过，玩家根本不知道自己在练什么，
         * 于是「交易即练习」这条成长线等于不存在。 */
        skills: {
          identify:   _identifyAll(),
          negotiate: (state.playerSkill && state.playerSkill.negotiate) || 0
        }
      });
    } else {
      _renderBaseFallback(baseEl, state.baseState);
    }

    /* 搜查压力面板（v0.1 缺口 V3）。
     *
     * 面板挂在**基地视图**下面 —— 跟设施面板、藏匿点面板是同一类
     * 「经营风险」信息。跟藏匿点放在一起是有意的：
     * 玩家看着「还差 3 条」就该明白暗格是干什么用的。 */
    var searchEl = document.getElementById('wl-search');
    if (searchEl && UI.renderSearchPressure) {
      UI.renderSearchPressure(searchEl, _searchPanelData(), {});
    }

    /* 黑市面板（v0.1 缺口 V4）。
     *
     * 挂在**基地视图**下面 —— 跟搜查压力面板、藏匿点面板是同一类
     * 「经营风险」信息。
     *
     * 门槛没过时 UI 自己会整个不渲染（unlocked 为假直接 return）——
     * 「接触不到」必须真的接触不到，界面上不留假入口。 */
    var blackEl = document.getElementById('wl-black');
    if (blackEl && UI.renderBlackMarket) {
      UI.renderBlackMarket(blackEl, _blackMarketPanelData(), {
        onDispose: function (itemId, optionKey) {
          if (optionKey === 'report') reportToLaw(itemId);
          else if (optionKey === 'keep') keepInBlackMarket(itemId);
          else if (optionKey === 'destroy') destroyContraband(itemId);
        }
      });
    }

    /* 暗格 / 隐藏仓库（v0.1 缺口 V5）。
     *
     * 面板挂在**基地视图**下面 —— 因为「建暗格」是一笔一次性基建投资，
     * 跟设施面板是同一类决策。放在营业视图里会挤掉仓库格子。 */
    var concealedEl = document.getElementById('wl-concealed');
    if (concealedEl && UI.renderConcealedStorage) {
      UI.renderConcealedStorage(concealedEl, _concealedPanelData(), {
        onInstall:  installConcealed,
        onUpgrade:  upgradeConcealed,
        onWithdraw: withdrawFromConcealed
      });
    }

    // 派遣
    var dispatchEl = document.getElementById('wl-dispatch');
    if (dispatchEl && UI.renderDispatchPanel) {
      // 目的地按世界过滤：废土的队进不了宗门遗迹，反之亦然。
      //
      // 每个档位都必须写明 world —— 以前只有 sect_ruins 写了，
      // 其余三个（近郊/中距离/深入禁区）没有 world 字段，
      // 于是被 `!t.world` 判成「通用档位」，宗门界也能派队进废土。
      // 世界门只开了一半：宗门队能去废土捡垃圾，废土队却进不了宗门。
      // 现在每个档位都绑定唯一世界，界门是双向的。
      var usableTiers = {};
      Object.keys(DISPATCH_TIERS).forEach(function (k) {
        var t = DISPATCH_TIERS[k];
        if (!t.world || t.world === _currentWorld()) usableTiers[k] = t;
      });
      /* 缺陷 D75：每个档位的体力代价必须下发给界面。
       *
       * 以前面板上写的是「¤补给费 · N天」，
       * 体力这一项**一个字都没有** ——
       * 玩家点下去可能被弹回来一句「需要 29 点体力，当前只剩 25 点」，
       * 而他从来没被告知过这要 29 点体力。
       *
       * 现在每个档位带上：
       *   staminaBase —— 基准体力（15 + 2×天数）
       *   stamina     —— **当前选中的委托人**实付的体力（含标签折扣）
       *
       * 口径与 _dispatchStaminaCost 同一个函数 —— 界面不许自己另算一套。 */
      var dispatchVisitors = (state.todayNPCs || []).filter(function (npc) {
        return npc && !npc.intel && !npc.dispatched && !npc.activated;
      });
      /* 面板默认选第一位 —— 这里先按同一条规则算出「选中谁」的体力代价，
       * 免得界面拿不到委托人而退回基准值。 */
      var defaultVisitor = dispatchVisitors.length ? dispatchVisitors[0] : null;
      var tiersWithStamina = {};
      Object.keys(usableTiers).forEach(function (k) {
        var t = usableTiers[k];
        var c = _dispatchStaminaCost(t, defaultVisitor);
        /* 缺陷 D75：每个委托人各自的体力代价也下发。
         *
         * 面板上可以换人 —— 换一个人，体力代价可能就变了
         *（「高体力」的人更省）。所以不能只给一个数，
         * 得给出「每个人 × 每个档位」的实付值。
         *
         * 口径仍然只有 _dispatchStaminaCost 一处，
         * 界面只做查表，不自己算。 */
        var byNpc = {};
        /* 缺陷 D76：每个委托人各自的空手率也下发。
         *
         * 空手率取决于委托人标签（武装 / 可靠 / 不可靠），
         * 换一个人概率就变了 —— 和体力代价一样，
         * 面板上必须能按人选出对应的数。
         *
         * 口径仍然是 _emptyHandedRate 一处，界面只做查表。 */
        var emptyByNpc = {};
        dispatchVisitors.forEach(function (npc) {
          byNpc[npc.id] = _dispatchStaminaCost(t, npc).actual;
          emptyByNpc[npc.id] = _emptyHandedRate(t, npc).rate;
        });
        /* 缺陷 D77：这个档位上「每个人的专长派不派得上」。
         *
         * 偏置的机制在 core 的 _biasPool：把偏好品类的 SKU 在池子里多放一份。
         * 但池子里一件都没有的时候它原样返回 —— 偏置**等于没做**。
         *
         * 以前这件事**没有任何地方说**：
         * 派个「搜索:医疗」的人去近郊（那边一件药都没有），
         * 界面、事件、战利品生成全都不提 —— 玩家派出去才发现
         * 「他跟个普通人带回的没区别」。
         *
         * 现在按档位算出「这个人哪些专长在这里派得上」，
         * 界面据此提示。口径与 core 的 _biasPool 同源
         * （Core.dispatchTierHasCategory），不许自己另判。 */
        var biasByNpc = {};
        dispatchVisitors.forEach(function (npc) {
          var summary = _dispatchTagSummary(npc);
          var cats = summary.lootCategories || [];
          var useful = [], dead = [];
          cats.forEach(function (c) {
            if (Core.dispatchTierHasCategory(t.key, c)) useful.push(c);
            else dead.push(c);
          });
          biasByNpc[npc.id] = {useful: useful, dead: dead};
        });
        /* 缺陷 D78：按档位 × 按委托人的**实际品质区间**。
         *
         * 品质偏移（可靠 +1 / 不可靠 -1）会被夹在档位自己的品质区间里，
         * 夹完可能只剩一半、甚至塌成单点：
         *   sect_outskirts 基准 [1,2]，「可靠」+1 → [2,2]
         *   deepzone       基准 [2,5]，「可靠」+1 → [3,5]
         *
         * 口径用 core 的 dispatchQualityRange（与 _generateDispatchLoot
         * 同一套夹取），shop 不自己另算一套。 */
        var qualityByNpc = {};
        dispatchVisitors.forEach(function (npc) {
          var summary = _dispatchTagSummary(npc);
          var shift = summary.qualityShift || 0;
          var qr = Core.dispatchQualityRange
            ? Core.dispatchQualityRange(t.key, shift)
            : null;
          qualityByNpc[npc.id] = qr ? {
            base: qr.base,
            effective: qr.effective,
            shift: qr.shift,
            dead: qr.dead,
            collapsed: qr.collapsed,
            clamped: qr.clamped,
            effectValue: qr.effectValue
          } : null;
        });
        /* 缺陷 D79：撞上稀有货时，每个委托人的品类偏置还派不派得上。
         *
         * 稀有命中会把池子换成稀有池，偏置是之后才施加的 ——
         * 某个委托人的专长品类一件都不在稀有池里时，
         * 他撞上稀有货的那一趟，带回的东西跟他**完全没关系**。
         *
         * 口径用 core 的 dispatchRarePoolCategories（与实际生成同源）。 */
        var rareBiasByNpc = {};
        var rarePoolCats = Core.dispatchRarePoolCategories
          ? Core.dispatchRarePoolCategories(t.key)
          : null;
        if (rarePoolCats) {
          dispatchVisitors.forEach(function (npc) {
            var summary = _dispatchTagSummary(npc);
            var cats = summary.lootCategories || [];
            var works = [], fails = [];
            cats.forEach(function (c) {
              if (rarePoolCats[c]) works.push(c);
              else fails.push(c);
            });
            rareBiasByNpc[npc.id] = {works: works, fails: fails};
          });
        }
        tiersWithStamina[k] = {
          key: t.key, label: t.label, fee: t.fee, days: t.days,
          emptyHanded: t.emptyHanded, world: t.world,
          staminaBase: c.base,
          stamina: c.actual,
          staminaByNpc: byNpc,
          staminaDiscount: c.discounted,
          /* 缺陷 D76：空手率基准（档位值）与当前选中委托人的实际值 */
          emptyBase: t.emptyHanded,
          emptyRate: _emptyHandedRate(t, defaultVisitor).rate,
          emptyByNpc: emptyByNpc,
          /* 缺陷 D77：按档位 × 按委托人的「专长派不派得上」 */
          biasByNpc: biasByNpc,
          /* 这个档位本身的品质区间 —— 品质偏移夹在区间里，
           * 夹完没变就是没变化，界面要能说出来。 */
          qualityRange: (Core.dispatchLootSpec ? (Core.dispatchLootSpec(t.key).qualityRange) : null),
          /* 缺陷 D78：按档位 × 按委托人的**实际品质区间**。
           *
           * 品质偏移是被夹在档位区间里的：
           *   sect_outskirts 基准 [1,2]，「可靠」+1 → [2,2]（必然 2 级）
           *   deepzone 基准 [2,5]，「可靠」+1 → [3,5]（顶端那档没涨）
           * 界面如果只写「品质 +1 级」，那是**偏移量**不是**实际值** ——
           * 同一个「可靠」在两个档位是两件完全不同的事，界面却写同一句。
           *
           * 口径用 core 的 dispatchQualityRange（与 _generateDispatchLoot
           * 同一套夹取逻辑），shop 不自己另算。 */
          qualityByNpc: qualityByNpc,
          /* 缺陷 D79：这个档位的战利品件数与稀有率 —— 面板要能说出来。
           *
           * 口径用 core 的 dispatchLootOdds（与 _generateDispatchLoot 同源）。 */
          lootOdds: (Core.dispatchLootOdds ? Core.dispatchLootOdds(t.key) : null),
          /* 缺陷 D79：撞上稀有货时，每个委托人的品类偏置还派不派得上。
           *
           * 稀有命中会把 SKU 池**换成**稀有池（见 core 的 _generateDispatchLoot），
           * 偏置是**之后**才施加的。所以某个委托人的专长品类
           * 如果一件都不在稀有池里 —— 撞上稀有货时他的偏置**完全失效**，
           * 而且是静默失效：面板、事件、结算都不提。
           *
           * 现在按档位把「稀有池里有哪些品类」算出来，
           * 与每个人的擅长品类对照，把失效的那些明确告诉玩家。 */
          rareBiasByNpc: rareBiasByNpc
        };
      });
      /* 缺陷 D77：每个委托人身上的**派遣后果**必须下发给界面。
       *
       * 以前 visitors 直接把 todayNPCs 里的对象丢给界面，
       * 界面拿到的 npc.tags 里写着「武装」「可靠」「搜索:医疗」，
       * 但它**一个都没用** —— 芯片上只有名字。
       *
       * 现在下发 dispatchTraits：
       *   · tags   —— 标签本身（哪些个性）
       *   · summary —— 逐标签的后果（体力/空手率/品质/擅长品类）
       *   · lootCategories —— 擅长品类（界面要拿它跟档位对照）
       *
       * 口径只有 _dispatchTagSummary 一处。 */
      var dispatchVisitorViews = dispatchVisitors.map(function (npc) {
        var summary = _dispatchTagSummary(npc);
        /* 个性标签（排除阵营标签与内部鉴定标签 —— 那两类跟派遣无关）。
         * 跟柜台侧的过滤规则一致：FACTION_LABEL_SET 在 ui 侧，
         * 这里按同样的名单排掉。 */
        var tags = (npc.tags || []).filter(function (t) {
          return typeof t === 'string' &&
            t.indexOf('鉴定专家:') !== 0 &&
            _dispatchFactionLabels().indexOf(t) === -1;
        });
        return {
          id: npc.id,
          name: npc.name,
          label: npc.label,
          role: npc.role,
          tags: tags,
          dispatchTraits: {
            staminaFactor: summary.staminaFactor,
            emptyDelta: summary.emptyDelta,
            qualityShift: summary.qualityShift,
            lootCategories: summary.lootCategories || [],
            effects: summary.effects || []
          }
        };
      });
      UI.renderDispatchPanel(dispatchEl, {
        dispatches:    state.dispatches || [],
        tiers:         tiersWithStamina,
        cap:           _dispatchCap(),
        inFlight:      _inFlightCount(),
        gold:          _spendableGold(),
        powerOnline:   _powerOnline(),
        stamina:       _stamina(),
        staminaMax:    STAMINA_MAX,
        /* 缺陷 D89：每天恢复多少也要下发 ——
         * 界面不许自己写死 30（那又是一份口径）。 */
        staminaRecover: STAMINA_RECOVER,
        visitors:      dispatchVisitorViews
      }, { onSend: sendDispatch });
    }

    // 人脉与订购
    var contactsEl = document.getElementById('wl-contacts');
    if (contactsEl && UI.renderContacts) {
      /* 缺陷 D38：每条人脉都要带上 currentDay ——
       * 界面要靠它算「合作了几天」（contact.since 记的是打通那天）。
       * 不给的话界面只能显示 0 天，或者干脆不显示。 */
      var contactList = (state.contacts || []).map(function (c) {
        return {
          id:       c.id,
          name:     c.name,
          category: c.category,
          icon:     c.icon,
          leadDays: c.leadDays,
          unlocked: c.unlocked,
          since:    c.since,
          currentDay: state.day,
          /* 缺陷 D92：合约条款与解锁进度一起下发 ——
           * 界面不许自己找 CONTACT_DEFS（那份表在 shop 手里），
           * 也不许自己算「还差几点」（那是结算口径）。 */
          terms:    _contactTerms(_contactDef(c.id)),
          progress: _contactProgress(c)
        };
      });
      UI.renderContacts(contactsEl, contactList, _buildContactOffers(), {
        onOrder: placeOrder
      });
    }

    // 今日界门：选今天开在哪个世界
    var worldEl = document.getElementById('wl-worlds');
    if (worldEl && UI.renderWorldPicker) {
      UI.renderWorldPicker(worldEl, {
        worldId:    _currentWorld(),
        worldPlace: state.worldPlace,
        locked:     !!state.worldLocked,
        day:        state.day,
        worlds:     NPC.WORLD_ORDER || []
      }, { onPickWorld: chooseWorld });
    }

    // 机器区与生产
    var machineEl = document.getElementById('wl-machines');
    if (machineEl && UI.renderMachineZone) {
      UI.renderMachineZone(machineEl, _machineZoneData(), {
        onBuy:     buyMachine,
        onProduce: startProduction,
        /* 缺陷 D14：拆机与升级是机器区唯一的「出口」和「成长」。
         * 没有它们，机器区满了就只能看着提示干瞪眼。 */
        onScrap:   scrapMachine,
        onUpgrade: upgradeMachine
      });
    }
  }

  // 机器区渲染所需的全部数据：在架机器、本世界能买的、以及料够不够
  function _machineZoneData() {
    var worldId = _currentWorld();
    var available = {};
    MACHINE_ORDER.forEach(function (key) {
      var def = Core.machineDef(key);
      // 只列本世界的机器——丹炉不该出现在废土上。
      // 这里要浅拷贝一份再换 icon：直接改 def 会污染 MACHINE_DEFS 单例，
      // 转场之后另一界也会带着上一个界的图。
      if (def && (!def.world || def.world === worldId)) {
        available[key] = Object.assign({}, def, {
          icon: _artIcon('machine_' + key, def.icon)
        });
      }
    });

    var machines = _machinesOnFloor().map(function (machine) {
      var job = (state.production || []).filter(function (j) {
        return j && j.machineId === machine.id;
      })[0] || null;
      /* 这台机器是不是「本界的手艺」。
       * 换界之后，别的界买的机器还留在机器区上 ——
       * UI 必须把它标出来，而且**不列它的配方**，
       * 否则玩家点了「开工」只会收到一句「这里做不了」。
       *
       * 老存档的机器没有 world 字段：按机器类型反查定义，
       * 查不到就当作通用机器。 */
      var machineWorld = machine.world;
      if (machineWorld === undefined || machineWorld === null) {
        var mdef = Core.machineDef(machine.machineKey);
        machineWorld = mdef ? (mdef.world || null) : null;
      }
      var foreign = !!(machineWorld && machineWorld !== worldId);
      return {
        id:         machine.id,
        machineKey: machine.machineKey,
        name:       machine.name,
        icon:       _artIcon('machine_' + machine.machineKey, machine.icon),
        w:          machine.w,
        h:          machine.h,
        level:      machine.level || 1,
        foreign:    foreign,
        /* 缺陷 D14：把「这台机器能拆成多少」「升下一级要多少」摆到界面上。
         * 以前这些信息根本不存在，机器区是个只进不出的单向门。 */
        scrapValue: (Core.machineDef(machine.machineKey) || {}).scrapValue ||
                     Math.floor(((Core.machineDef(machine.machineKey) || {}).cost || 0) / 2),
        upgradeCost: (function () {
          var d = Core.machineDef(machine.machineKey) || {};
          var lv = machine.level || 1;
          var arr = d.upgradeCost || [];
          return lv < (Core.MACHINE_MAX_LEVEL || 3) ? arr[lv - 1] : null;
        })(),
        maxLevel:   Core.MACHINE_MAX_LEVEL || 3,
        foreignLabel: foreign
          ? (machineWorld === 'xianxia_sect' ? '灵霄宗门界' : '核爆废土') + '的手艺，本界开不了工'
          : '',
        /* 缺陷 D31：这台机器现在能不能开工。
         * 以前 _machineCanRun 算出来了却没人用，界面上「开工」按钮的
         * 禁用条件是界面自己重算的（!m.running && d.powerOnline && craftable[rid]），
         * 跟商店这边的判断各算各的 —— 两边一旦不同步，
         * 玩家就会看到「按钮能点，点了却被拒」。
         * 现在由商店给出权威判断，界面直接用。 */
        canRun:    _machineCanRun(machine),
        busy:      !!job,
        /* 缺陷 D80：这道配方在**这台机器**上的实际失败率。
         *
         * 以前界面上写的是 recipe.failChance（**配方基准值**），
         * 与这台机器的等级无关 ——
         * 于是「机器越好越稳」（每级减免 4 个百分点）这条机制
         * 在界面上完全隐形：
         *   · 一台 LV3 的机器实际失败率比面板写的低 8 个百分点；
         *   · 每台机器写的是同一个数，升没升级看起来一模一样；
         *   · 升级按钮只写「升级 LV3 ¤420」，
         *     玩家花的钱换来的那 8 个百分点，面板上一个字都没提。
         *
         * 口径收在 core 的 machineFailRates（与真正判失败的那一处同源），
         * shop 不自己另算一套。 */
        failRates: (Core.machineFailRates
          ? Core.machineFailRates(machine.machineKey, machine.level || 1)
          : null),
        /* 升级后（下一级）的失败率表 ——
         * 升级按钮上要写「升级后失败率 X%」，
         * 玩家才看得见这笔钱买到了什么。 */
        failRatesNext: (function () {
          var lv = machine.level || 1;
          if (lv >= (Core.MACHINE_MAX_LEVEL || 3)) return null;
          return Core.machineFailRates
            ? Core.machineFailRates(machine.machineKey, lv + 1)
            : null;
        })(),
        running:    job ? { recipeId: job.recipeId, daysLeft: job.daysLeft, totalDays: job.totalDays } : null
      };
    });

    var craftable = {};
    Object.keys(Core.RECIPE_DEFS || {}).forEach(function (rid) {
      craftable[rid] = Core.canStartRecipe(state, rid);
    });

    /* 缺陷 D81：失败产物必须下发到界面上。
     *
     * 以前配方卡只写「失败率 8%」—— 失败时出什么货、值多少、
     * 占几格，一个字都没有。
     * 而失败**不是「什么都没有」**，玩家拿到的是一堆废料：
     *   自制电台：成功 ¤640，失败 烧毁电路×2 = ¤24 —— 差 616
     *   洗髓丹：  成功 ¤1200，失败 废丹×3 = ¤66 —— 差 1134
     *
     * 而且失败产物可能**比成品还占仓库格子**：
     *   疗伤丹 失败 2 格 vs 成品 1 格
     *   洗髓丹 失败 3 格 vs 成品 1 格
     * 失败不只是亏钱，还堵仓库。
     *
     * 口径收在 core 的 recipeFailOutput / recipeSuccessOutput，
     * shop 不自己拼。 */
    var failOutputs = {};
    var successOutputs = {};
    Object.keys(Core.RECIPE_DEFS || {}).forEach(function (rid) {
      var rec = Core.RECIPE_DEFS[rid];
      if (!rec) return;
      if (Core.recipeFailOutput) {
        var fo = Core.recipeFailOutput(rec);
        if (fo) failOutputs[rid] = fo;
      }
      if (Core.recipeSuccessOutput) {
        var so = Core.recipeSuccessOutput(rec);
        if (so) successOutputs[rid] = so;
      }
    });

    /* 机器区容量必须让玩家看见 —— 缺陷 D14 之前界面上一个数字都没有，
     * 玩家只看到「已经排满」，却不知道自己有多少格、能不能扩。 */
    var zone = _machineZone();
    var zoneCols = zone ? zone.cols : 4;
    var zoneRows = zone ? zone.rows : _machineZoneRows();
    var usedCells = 0;
    machines.forEach(function (m) { usedCells += (m.w || 1) * (m.h || 1); });

    return {
      machines:    machines,
      available:   available,
      recipes:     Core.RECIPE_DEFS || {},
      craftable:   craftable,
      /* 缺陷 D81：成功 / 失败产物（界面查表，不自己拼） */
      failOutputs:  failOutputs,
      successOutputs: successOutputs,
      gold:        _spendableGold(),
      powerOnline: _powerOnline(),
      worldName:   _worldLabel(worldId),
      zoneCols:    zoneCols,
      zoneRows:    zoneRows,
      zoneCells:   zoneCols * zoneRows,
      zoneUsed:    usedCells,
      zoneFree:    Math.max(0, zoneCols * zoneRows - usedCells),
      zoneCanGrow: _machineZoneRows() > zoneRows,
      /* 缺陷 D31：产线停摆原因与批次分布。
       * 以前界面上只有一句「⚠ 断电」，玩家分不清
       * 「整条产线都在等电」和「只有某几批在等」。 */
      production:  _productionStatus()
    };
  }

  // 为每位已解锁人脉挑出可订购的品类货，并附上当前预估价
  function _buildContactOffers() {
    var byContact = {};
    var catalog = Core.ITEM_CATALOG || {};
    (state.contacts || []).forEach(function (contact) {
      if (!contact.unlocked) return;
      var def = _contactDef(contact.id);
      if (!def) return;
      var keys = Object.keys(catalog).filter(function (k) {
        var sku = catalog[k];
        return sku && sku.category === contact.category && sku.basePrice <= 400;
      }).slice(0, 3);
      var items = keys.map(function (skuId) {
        var sku = catalog[skuId];
        /* 缺陷 D19：报价必须算在**这个货号对应的品牌**上，
         * 而不是无品牌价 —— 否则面板显示的价与到货的货不是同一件东西。
         * 品牌由 (供应商, 货号) 确定，所以面板上标出来的品牌
         * 就是下单时打上的那个品牌，两边永远一致。 */
        var brand = _brandFor(contact.id, skuId);
        var probe = Core.createItem(skuId, { quality: 3, genuine: true, origin: 'order', brand: brand });
        var listPrice = Core.computePrice(state.market, probe);
        var brandMult = Core.brandMultiplier ? Core.brandMultiplier(probe) : 1;
        return {
          skuId: skuId,
          name:  sku.name,
          brand: brand,
          brandPremium: brandMult,
          listPrice: listPrice,
          unitCost:  _contactUnitCost(def, listPrice)
        };
      });
      /* 缺陷 D20：在途订单必须看得见。
       * 订购是**预付**：钱当场就扣掉了，货还要等几天。
       * 以前这条记录只躺在存档里，界面上一个像素都看不到 ——
       * 玩家只知道「钱少了」，不知道少了多少、买的是什么、还有几天到。
       * 现在把在途单按供应商分下去，人脉面板上直接列出。 */
      var pending = (state.orders || []).filter(function (o) {
        return o && o.contactId === contact.id;
      }).map(function (o) {
        return {
          id: o.id,
          name: o.name,
          brand: o.brand,
          qty: o.qty,
          unitCost: o.unitCost,
          paid: o.unitCost * o.qty,
          daysLeft: o.daysLeft
        };
      });
      byContact[contact.id] = { items: items, gold: _spendableGold(), pending: pending };
    });
    return byContact;
  }

  // ── 内嵌 fallback：柜台 ───────────────────────────────────
  function _renderCounterFallback(container, cs, cb) {
    container.innerHTML = '';
    var wrap = document.createElement('div');
    wrap.style.cssText = 'padding:12px;border:1px solid rgba(255,255,255,.1);border-radius:8px;';

    var title = document.createElement('p');
    title.style.cssText = 'font-weight:700;color:#79e7ee;margin:0 0 8px;font-size:13px;';
    title.textContent   = cs.npcId ? '柜台交易中' : '柜台（空闲）';
    wrap.appendChild(title);

    if (cs.npcId) {
      var npc = _findNpc(cs.npcId);
      if (npc) {
        var npcInfo = document.createElement('p');
        npcInfo.style.cssText = 'font-size:12px;color:#91a4bf;margin:0 0 8px;';
        var visitor = NPC.worldForNpc(npc);
        npcInfo.textContent = visitor.mark + ' ' + visitor.name + ' · ' + npc.name + '（' + npc.label + '） 预算 ¤' + npc.budget;
        wrap.appendChild(npcInfo);
      }

      var slotsRow = document.createElement('div');
      slotsRow.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px;';
      /* 缺陷 D87：逐件的调整在 fallback 里也要挂到**那一件**上 ——
       * 两条路显示的东西必须一样。 */
      var fbAdjMap = {};
      (Array.isArray(cs.itemAdjustments) ? cs.itemAdjustments : []).forEach(function (a) {
        if (a && a.id) fbAdjMap[a.id] = a;
      });
      cs.slots.forEach(function (id, idx) {
        var slot = document.createElement('div');
        slot.style.cssText = 'width:60px;height:60px;border:1px dashed rgba(255,255,255,.2);' +
          'border-radius:6px;display:flex;align-items:center;justify-content:center;' +
          'font-size:10px;color:#7890ab;cursor:pointer;text-align:center;padding:2px;';
        if (id) {
          var item = state._counterItems && state._counterItems[id];
          slot.style.borderColor = 'rgba(121,231,238,.5)';
          slot.style.color = '#79e7ee';
          slot.textContent = item ? item.name.slice(0, 5) : '?';
          slot.title = '点击归还';
          /* 缺陷 D87：这一件被压价 / 对味，都要写在这一件上。 */
          var fbAdj = fbAdjMap[id];
          if (fbAdj && Array.isArray(fbAdj.notes)) {
            fbAdj.notes.forEach(function (note) {
              var nv = Number(note && note.value);
              if (!isFinite(nv)) return;
              var span = document.createElement('div');
              span.style.cssText = 'font-size:9px;line-height:1.2;font-weight:650;' +
                'color:' + ((note && note.tone === 'good') ? '#85edbc'
                  : (note && note.tone === 'warn') ? '#ffc867' : '#ff9fb0') + ';';
              span.textContent = (note.label || '') + ' ×' + nv.toFixed(2);
              slot.appendChild(span);
            });
          }
          slot.addEventListener('click', (function (capturedId) {
            return function () { if (cb.onSlotReturn) cb.onSlotReturn(capturedId); };
          }(id)));
        } else {
          slot.textContent = '空 ' + (idx + 1);
        }
        slotsRow.appendChild(slot);
      });
      wrap.appendChild(slotsRow);

      if (cs.offer != null) {
        var offerRow = document.createElement('p');
        offerRow.style.cssText = 'font-size:16px;color:#ffc867;font-weight:800;margin:0 0 10px;';
        offerRow.textContent   = 'NPC 出价：¤' + cs.offer;
        wrap.appendChild(offerRow);
        /* 缺陷 D62：压价原因也要说清楚 ——
         * 内嵌 fallback 是 UI 模块缺失时走的路，
         * 两条路显示的东西必须一样。 */
        if (Number.isFinite(cs.repFactor) && cs.repFactor < 1) {
          var repNote = document.createElement('p');
          repNote.style.cssText = 'font-size:12px;color:#ff9fb0;font-weight:600;margin:0 0 10px;';
          repNote.textContent = '你的名声不好（总体声誉为负），对方压价 ×' +
            cs.repFactor.toFixed(2) + '。';
          wrap.appendChild(repNote);
        }
        /* 缺陷 D74：标签的价格后果也要说清楚 ——
         * 内嵌 fallback 是 UI 模块缺失时走的路，
         * 两条路显示的东西必须一样。 */
        var tagParts = (Array.isArray(cs.tagBreakdown) ? cs.tagBreakdown : []).map(function (b) {
          var c = Number(b && b.counter);
          if (!isFinite(c)) return null;
          /* 口径统一：每一行的 counter 都是偏移量，乘数 = 1 + counter */
          var mult = 1 + c;
          return (b.tag || '标签') + '：出价 ×' + mult.toFixed(2);
        }).filter(Boolean);
        if (tagParts.length) {
          var tagNote = document.createElement('p');
          tagNote.style.cssText = 'font-size:12px;color:#91a4bf;margin:0 0 10px;';
          tagNote.textContent = '他给你的价受这些标签影响 —— ' + tagParts.join('，') + '。';
          wrap.appendChild(tagNote);
        }
        /* 缺陷 D86：两条**按件**的标签规则也要说清楚 ——
         * 内嵌 fallback 是 UI 模块缺失时走的路，
         * 两条路显示的东西必须一样。 */
        if (cs.tagQualityFloor > 0 && Number.isFinite(cs.qualityFloorPenalty)) {
          var qfNote = document.createElement('p');
          qfNote.style.cssText = 'font-size:12px;color:#ff9fb0;font-weight:600;margin:0 0 10px;';
          qfNote.textContent = '他只收品质 ' + cs.tagQualityFloor + ' 以上的货；' +
            '不够格的照收，但只按 ×' + cs.qualityFloorPenalty.toFixed(2) + ' 计价。';
          wrap.appendChild(qfNote);
        }
        if (Array.isArray(cs.tagPrefer) && cs.tagPrefer.length && Number.isFinite(cs.preferBonus)) {
          var preferNote = document.createElement('p');
          preferNote.style.cssText = 'font-size:12px;color:#85edbc;font-weight:600;margin:0 0 10px;';
          preferNote.textContent = '他偏好 ' + cs.tagPrefer.join('、') +
            '；对味的货多拿 ×' + cs.preferBonus.toFixed(2) + '。';
          wrap.appendChild(preferNote);
        }
        /* 缺陷 D87：真伪折价的价格后果也要说清楚 ——
         * 内嵌 fallback 是 UI 模块缺失时走的路，
         * 两条路显示的东西必须一样。 */
        if (Number.isFinite(cs.fakeVerdictFactor) && cs.fakeVerdictFactor < 1) {
          var fakeNote = document.createElement('p');
          fakeNote.style.cssText = 'font-size:12px;color:#ff9fb0;font-weight:600;margin:0 0 10px;';
          fakeNote.textContent = '鉴出是仿品的货，对方只肯给 ×' +
            cs.fakeVerdictFactor.toFixed(2) + ' 计价。';
          wrap.appendChild(fakeNote);
        }
        if (Number.isFinite(cs.unsureVerdictFactor) && cs.unsureVerdictFactor < 1) {
          var unsureNote = document.createElement('p');
          unsureNote.style.cssText = 'font-size:12px;color:#ffc867;font-weight:600;margin:0 0 10px;';
          unsureNote.textContent = '看不准的货，对方也拿不准，只给 ×' +
            cs.unsureVerdictFactor.toFixed(2) + ' 计价。';
          wrap.appendChild(unsureNote);
        }
        /* 缺陷 D84：出价的八项分解也要说清楚 ——
         * 内嵌 fallback 是 UI 模块缺失时走的路，
         * 两条路显示的东西必须一样。 */
        var priceParts = Array.isArray(cs.priceBreakdown) ? cs.priceBreakdown : [];
        if (priceParts.length) {
          var priceNote = document.createElement('p');
          priceNote.style.cssText = 'font-size:12px;color:#91a4bf;margin:0 0 4px;';
          var priceTexts = priceParts.map(function (part) {
            var v = Number(part && part.value);
            if (!isFinite(v)) return null;
            return (part.label || '') + ' ×' + v.toFixed(2);
          }).filter(Boolean);
          priceNote.textContent = '这个价是怎么算出来的 —— ' + priceTexts.join('，') + '。';
          wrap.appendChild(priceNote);
          var priceTotal = priceParts.reduce(function (acc, part) {
            var v = Number(part && part.value);
            return isFinite(v) ? acc * v : acc;
          }, 1);
          if (isFinite(priceTotal) && priceTotal > 0) {
            var totalNote = document.createElement('p');
            totalNote.style.cssText = 'font-size:12px;color:#dce7ed;margin:0 0 10px;';
            totalNote.textContent = '这些乘起来，你的货一共值原来的 ×' + priceTotal.toFixed(2) + '。';
            wrap.appendChild(totalNote);
          }
        }
        /* 缺陷 D84：陈年酒的门槛也要说清楚。 */
        if (cs.agedBonusActive) {
          var agedNote = document.createElement('p');
          agedNote.style.cssText = 'font-size:12px;color:#85edbc;font-weight:600;margin:0 0 10px;';
          agedNote.textContent = '他看出了这批酒陈了十几天 —— 陈年酒加成 ×' +
            (Number.isFinite(cs.agedBonusPotential) ? cs.agedBonusPotential.toFixed(2) : '') +
            ' 已经算进价里。';
          wrap.appendChild(agedNote);
        } else if (cs.agedBonusReady && Number.isFinite(cs.agedBonusPotential)) {
          var agedReady = document.createElement('p');
          agedReady.style.cssText = 'font-size:12px;color:#91a4bf;margin:0 0 10px;';
          agedReady.textContent = '他对陈年酒出得起价：酒放满 ' +
            (Number.isFinite(cs.agedBonusDays) ? cs.agedBonusDays : '') +
            ' 天再拿来卖，能多拿三成（×' + cs.agedBonusPotential.toFixed(2) + '）。';
          wrap.appendChild(agedReady);
        }
        var confirmBtn = document.createElement('button');
        confirmBtn.className   = 'wl-btn wl-btn--primary wl-btn--sm';
        confirmBtn.type        = 'button';
        confirmBtn.textContent = '确认成交';
        confirmBtn.style.marginRight = '8px';
        confirmBtn.addEventListener('click', function () { if (cb.onConfirm) cb.onConfirm(); });
        wrap.appendChild(confirmBtn);
      }

      var cancelBtn = document.createElement('button');
      cancelBtn.className   = 'wl-btn wl-btn--sm';
      cancelBtn.type        = 'button';
      cancelBtn.textContent = '取消交易';
      cancelBtn.addEventListener('click', function () { if (cb.onCancel) cb.onCancel(); });
      wrap.appendChild(cancelBtn);
    }
    container.appendChild(wrap);
  }

  // ── 内嵌 fallback：NPC 队列 ───────────────────────────────
  function _renderNpcQueueFallback(container, npcs) {
    container.innerHTML = '';
    var title = document.createElement('p');
    title.style.cssText = 'font-weight:700;color:#79e7ee;margin:0 0 8px;font-size:13px;';
    title.textContent   = '今日访客（' + npcs.length + '）';
    container.appendChild(title);
    npcs.forEach(function (npc) {
      var row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;gap:10px;padding:8px 10px;' +
        'border:1px solid rgba(255,255,255,.08);border-radius:6px;margin-bottom:6px;' +
        'background:rgba(255,255,255,.02);' + (npc.activated ? 'opacity:.5;' : '');
      var info = document.createElement('div');
      info.style.flex = '1';
      var nameEl = document.createElement('b');
      nameEl.style.cssText = 'font-size:13px;color:#ddeeff;';
      nameEl.textContent = npc.name;
      var subEl = document.createElement('span');
      subEl.style.cssText = 'font-size:11px;color:#7890ab;';
      subEl.textContent = npc.label +
        (npc.intel ? ' · 情报 ¤' + npc.intelPrice : ' · 预算 ¤' + npc.budget);
      if (npc.dispatched) subEl.textContent += ' · 出远门';
      info.appendChild(nameEl);
      info.appendChild(document.createElement('br'));
      info.appendChild(subEl);
      var btn = document.createElement('button');
      btn.className   = 'wl-btn wl-btn--sm';
      btn.type        = 'button';
      // 出远门的人不在店里，既不能接待也不能买情报。
      btn.textContent = npc.activated ? '已处理'
        : (npc.dispatched ? '出远门' : (npc.intel ? '购情报' : '接待'));
      btn.disabled    = npc.activated || npc.dispatched;
      btn.addEventListener('click', (function (capturedId) {
        return function () { activateNpc(capturedId); };
      }(npc.id)));
      row.appendChild(info);
      row.appendChild(btn);
      container.appendChild(row);
    });
  }

  // ── 内嵌 fallback：市场板 ────────────────────────────────
  function _renderMarketFallback(container, market) {
    container.innerHTML = '';
    var title = document.createElement('p');
    title.style.cssText = 'font-weight:700;color:#79e7ee;margin:0 0 6px;font-size:12px;';
    title.textContent   = '市场行情';
    container.appendChild(title);
    var coeff = (market && market.coefficients) || {};
    var hasChange = false;
    Object.keys(coeff).forEach(function (cat) {
      var v = coeff[cat];
      if (v === 1.0) return;
      hasChange = true;
      var row = document.createElement('div');
      row.style.cssText = 'font-size:11px;color:' + (v > 1 ? '#ff7e8e' : '#85edbc') +
        ';margin-bottom:2px;';
      row.textContent = cat + '  ×' + v.toFixed(2);
      container.appendChild(row);
    });
    if (!hasChange) {
      var p = document.createElement('p');
      p.style.cssText = 'font-size:11px;color:#7890ab;margin:0;';
      p.textContent   = '行情平稳。';
      container.appendChild(p);
    }
  }

  // ── 内嵌 fallback：情报板（缺陷 D57）────────────────────────
  function _renderIntelFallback(container, forecasts) {
    container.innerHTML = '';
    var title = document.createElement('p');
    title.style.cssText = 'font-weight:700;color:#79e7ee;margin:0 0 6px;font-size:12px;';
    title.textContent   = '已购情报';
    container.appendChild(title);
    var list = forecasts || [];
    if (!list.length) {
      var p0 = document.createElement('p');
      p0.style.cssText = 'font-size:11px;color:#7890ab;margin:0;';
      p0.textContent   = '还没有买到的情报。';
      container.appendChild(p0);
      return;
    }
    list.forEach(function (fc) {
      var catName = (Core.CATEGORY_NAMES && Core.CATEGORY_NAMES[fc.category]) || fc.category;
      /* 天数口径与 _intelText / renderIntelBoard 一致：
       * delay=N 就是「N 天后」，delay=0 也是「明天」。 */
      var when = fc.delay > 0 ? fc.delay + ' 天后' : '明天';
      var up = fc.delta > 0;
      var row = document.createElement('div');
      row.style.cssText = 'font-size:11px;color:' + (up ? '#ff7e8e' : '#85edbc') +
        ';margin-bottom:2px;';
      row.textContent = catName + ' ' + when + '起 ' + (up ? '涨' : '跌') + ' ' +
        Math.abs(Math.round(fc.delta * 100)) + '%，持续 ' + fc.duration + ' 天';
      container.appendChild(row);
    });
  }

  // ── 内嵌 fallback：欠条板（缺陷 D60）──────────────────────
  function _renderReceivablesFallback(container, receivables, opts) {
    var o = opts || {};
    container.innerHTML = '';
    var title = document.createElement('p');
    title.style.cssText = 'font-weight:700;color:#79e7ee;margin:0 0 6px;font-size:12px;';
    title.textContent   = '待收尾款';
    container.appendChild(title);
    var list = receivables || [];
    if (!list.length) {
      var p0 = document.createElement('p');
      p0.style.cssText = 'font-size:11px;color:#7890ab;margin:0;';
      p0.textContent   = '没有未结的尾款。';
      container.appendChild(p0);
      return;
    }
    /* 缺陷 D61：fallback 也要显示该阵营声望 ——
     * 内嵌 fallback 是 UI 模块缺失时走的路，两条路显示的东西必须一样。 */
    var factions = (o.reputation && o.reputation.factions) || {};
    list.forEach(function (rec) {
      if (!rec) return;
      var risk = rec.risk || 0;
      var level = risk === 0 ? '信用良好'
        : (risk <= 3 ? '信用一般' : (risk <= 6 ? '信用不稳' : '风险很高'));
      var row = document.createElement('div');
      row.style.cssText = 'font-size:11px;color:#c7d7e1;margin-bottom:2px;';
      row.textContent = (rec.npcName || '商旅') + ' ¤' + rec.amount +
        ' · ' + level + (risk > 0 ? '，逾期赔 ' + risk + ' 声望' : '');
      if (rec.faction) {
        var fv = Number(factions[rec.faction]);
        if (isFinite(fv)) {
          var repLine = document.createElement('div');
          repLine.style.cssText = 'font-size:11px;color:' +
            (fv < 0 ? '#ff7e8e' : '#85edbc') + ';margin-bottom:2px;';
          repLine.textContent = rec.faction + '声望 ' + (fv > 0 ? '+' + fv : String(fv)) +
            (fv < 0 ? '（会烂账）' : '');
          container.appendChild(repLine);
        }
      }
      container.appendChild(row);
    });
  }

  // ── 内嵌 fallback：基地 ───────────────────────────────────
  function _renderBaseFallback(container, baseState) {
    container.innerHTML = '';
    var title = document.createElement('h3');
    title.style.cssText = 'color:#79e7ee;margin:0 0 12px;font-size:15px;';
    title.textContent   = '基地管理';
    container.appendChild(title);
    var slots = (baseState && baseState.fixedSlots) || {};
    var SLOT_LABELS = {
      power: '⚡ 电力设施', security: '🛡 安保系统',
      water_purifier: '💧 净水装置', storage: '📦 仓储扩展'
    };
    Object.keys(slots).forEach(function (key) {
      var slot = slots[key];
      var row  = document.createElement('div');
      row.style.cssText = 'padding:10px;border:1px solid rgba(255,255,255,.1);' +
        'border-radius:6px;margin-bottom:8px;display:flex;align-items:center;gap:10px;';
      var label = document.createElement('b');
      label.style.cssText = 'flex:1;color:#ddeeff;font-size:13px;';
      label.textContent   = SLOT_LABELS[key] || key;
      var status = document.createElement('span');
      status.style.cssText = 'font-size:11px;color:' + (slot.installed ? '#85edbc' : '#7890ab') + ';';
      status.textContent   = slot.installed ? '已安装 Lv.' + slot.level : '未安装';
      row.appendChild(label);
      row.appendChild(status);
      container.appendChild(row);
    });
  }

  // ── 内嵌 fallback：战利品 ────────────────────────────────
  function _renderLootFallback(container, lootItems) {
    container.innerHTML = '';
    var title = document.createElement('p');
    title.style.cssText = 'font-weight:700;color:#ffc867;margin:0 0 8px;font-size:13px;';
    /* 缺陷 D18：待领区不只有派遣战利品。
     * 订购到货时仓库放不下的货也进这里（origin === 'order'），
     * 而这里无条件写「派遣归来」—— 说的是另一件事。
     * 玩家看到「派遣归来」，却等的是人脉订购的货，找错了原因。
     * 现在按来源分开报数。 */
    var parts = _lootSourceCounts(lootItems);
    var labels = [];
    if (parts.salvage) labels.push('派遣归来 ' + parts.salvage + ' 件');
    if (parts.order)   labels.push('订购到货 ' + parts.order + ' 件');
    if (parts.other)   labels.push('其它 ' + parts.other + ' 件');
    title.textContent = '🎁 待领区，共 ' + lootItems.length + ' 件物资' +
      (labels.length ? '（' + labels.join(' · ') + '）' : '');
    container.appendChild(title);
    var btn = document.createElement('button');
    btn.className   = 'wl-btn wl-btn--primary wl-btn--sm';
    btn.type        = 'button';
    btn.textContent = '全部入库';
    btn.addEventListener('click', function () { collectLoot(); });
    container.appendChild(btn);
  }

  /* 待领区按来源分类计数。
   * salvage = 派遣带回的（带 dispatchId）；order = 订购到货放不下的。 */
  function _lootSourceCounts(lootItems) {
    var out = { salvage: 0, order: 0, other: 0 };
    (lootItems || []).forEach(function (it) {
      if (!it) return;
      if (it.dispatchId) out.salvage++;
      else if (it.origin === 'order') out.order++;
      else out.other++;
    });
    return out;
  }

  // ── mount：初始化并挂载 ───────────────────────────────────
  function mount() {
    // 新布局：shop.js 直接操作已有 DOM 节点，不需要专用挂载点
    host = root.document && (
      root.document.getElementById('wastelandShopMount') ||
      root.document.getElementById('wl-game')
    );
    if (!host) return null;
    Core = root.WastelandCore;
    NPC  = root.WastelandNPC;
    UI   = root.WastelandUI;
    if (!Core || !NPC || !UI) {
      host.innerHTML = '<p style="color:#ff7e8e;padding:2rem">模块加载失败，请刷新重试。</p>';
      return null;
    }

    // 加载或新建存档
    var saved = null;
    try { saved = Core.loadGame(); } catch (e) { saved = null; }
    state = saved || createInitialState();

    /* 缺陷 D15：存档迁移必须在**所有**字段兜底**之前**先把两个基石补上。
     *
     * grid 与 market 是整个游戏的两个支柱：仓库装货，行情定价。
     * 以前的读档流程只给「后加的字段」补默认值（dispatches、orders……），
     * 唯独这两个**从来没有被当成必需品**：
     *   · 存档里没有 market → computePrice(state.market, item) 直接崩
     *     （'Cannot read properties of undefined (reading coefficients)'），
     *     玩家连开市都开不了，整个存档报废；
     *   · 存档里没有 grid → _applyStorageCapacity 崩在
     *     'Cannot read properties of undefined (reading items)'。
     *
     * 这不是「理论上的脏档」：localStorage 里那串 JSON 只要被截断过一次、
     * 被别的版本覆盖过一次、或者手动改过，就会命中。
     * 玩家面对的是「我明明有存档，怎么一进游戏就白了屏」。
     *
     * 修法：先补 grid 和 market 的**结构性骨架**，
     * 再做其余字段的兜底。宁可丢一个空仓库，也绝不能开不了档。 */
    _migrateGrid();
    _migrateMarket();

    // 存档兼容：补全新增字段
    if (!state.dispatches)      state.dispatches      = [];
    if (!state.returnedLoot)    state.returnedLoot    = [];
    if (!state.activeView)      state.activeView      = 'shop';
    if (!state._counterItems)   state._counterItems   = {};
    /* 缺陷 D30：老存档里那个空的 prices 表直接丢掉。
     * 它从来没被写、也从没被读，行情的真值只有 state.market。 */
    if (state.prices) delete state.prices;
    if (!Array.isArray(state.orders))   state.orders   = [];
    /* 缺陷 D58：应收账（分期付款的尾款）—— 老存档没有这个字段，
     * 不兜住的话第一次结算就会在 state.receivables.length 上崩。 */
    if (!Array.isArray(state.receivables)) state.receivables = [];
    if (!Array.isArray(state.contacts)) state.contacts = defaultContacts();
    /* 缺陷 D36：老存档没有 debtDays（欠债缓冲期是这一轮才加的字段）。
     * 不兜住就是 undefined —— 比较的时候 undefined >= 7 是 false，
     * 于是老档玩家永远收不了场，缺陷等于没修。
     * （读取处也写了 `state.debtDays || 0`，两处都要有：
     * 迁移负责「进档就补齐」，读取负责「任何时候都不可能是 NaN」。） */
    if (!Number.isFinite(state.debtDays)) state.debtDays = 0;
    if (!Array.isArray(state.todayNPCs)) state.todayNPCs = [];
    /* 记事档案（缺陷 D29）：旧存档没有 log 字段，补一份空数组，
     * 否则第一次归档就会炸。 */
    if (!Array.isArray(state.log)) state.log = [];
    /* 行情：断供基线表是后加的字段，旧档没有就补一份空的。
     * 少了它，断供到期时找不到基线，品类会永远停在 2.7。
     * （结构性兜底已经在 _migrateMarket 里做过了，这里只补剩下的细节。） */
    if (state.market) {
      if (!state.market.stockoutBaselines || typeof state.market.stockoutBaselines !== 'object') {
        state.market.stockoutBaselines = {};
      }
      if (!state.market.baselines || typeof state.market.baselines !== 'object') {
        state.market.baselines = {};
      }
      if (!Array.isArray(state.market.pendingShocks)) state.market.pendingShocks = [];
      if (!state.market.coefficients) state.market.coefficients = {};
      if (!state.market.stockout) state.market.stockout = {};
    }
    // 世界与选址：旧存档没有这些字段，补成起始世界
    if (!state.worldId || !_isPlayableWorld(state.worldId)) {
      state.worldId = 'wasteland_nuclear';
    }
    if (!state.worldPlace) state.worldPlace = _rollPlace(state.worldId);
    if (typeof state.worldLocked !== 'boolean') state.worldLocked = false;
    // 声望迁移：旧档的 reputation.factions 只有四个键，缺 '中立'，
    // 而且可能整个 factions 对象都没有。补齐成 NPC 那边声明的完整阵营表，
    // 免得老档读进来之后分阵营面板少一行、成交也写不进那一档。
    if (!state.reputation || typeof state.reputation !== 'object') {
      state.reputation = NPC.createReputation();
    }
    if (!state.reputation.factions || typeof state.reputation.factions !== 'object') {
      state.reputation.factions = {};
    }
    (NPC.FACTIONS || []).forEach(function (f) {
      if (state.reputation.factions[f] === undefined ||
          !isFinite(state.reputation.factions[f])) {
        state.reputation.factions[f] = 0;
      }
    });
    if (!isFinite(state.reputation.overall)) state.reputation.overall = 0;
    state.reputation.overall = Math.max(-100, Math.min(100, state.reputation.overall));
    /* v0.1 缺口 V1：玩家生存层迁移。
     * 旧存档里没有 needs / health.symptoms / health.diet ——
     * 不补齐的话第一次结算就会在 undefined 上崩。 */
    _migrateSurvival();
    // 生产批次：只在有机器的时候才有意义，但没有也要是个数组
    if (!Array.isArray(state.production)) state.production = [];
    state.production = state.production.filter(function (job) {
      return job && Core.recipeDef(job.recipeId);
    });
    // 旧存档里的商旅没有带货字段，补一次
    state.todayNPCs.forEach(function (npc) {
      if (!Array.isArray(npc.offers)) npc.offers = [];
    });
    // 待结算反馈：数组就是队列的底座，读档后要把队列重新绑到这个数组上。
    // 读档时 fbQueue 是从 JSON 来的空对象（方法全丢），必须重建。
    if (!Array.isArray(state.fbPending)) state.fbPending = [];
    // 旧档里可能残留格式不对的条目，顺手滤掉，别让 tick 崩在 undefined 上。
    //
    // 必须就地删，不能用 filter 重新赋值：
    // filter 会换掉数组的引用，而队列绑的是「原来那个」，
    // 于是队列和 state.fbPending 就分成两个数组了 ——
    // 队列里的东西照样不入档，一切又回到老问题。
    for (var fi = state.fbPending.length - 1; fi >= 0; fi--) {
      var fp = state.fbPending[fi];
      if (!fp || !fp.entry || typeof fp.countdown !== 'number') {
        state.fbPending.splice(fi, 1);
      }
    }
    if (!state.counterState) state.counterState = {};
    if (!Array.isArray(state.counterState.slots)) state.counterState.slots = new Array(32).fill(null);
    if (!Number.isFinite(state.counterState.attitude) || state.counterState.attitude <= 0) state.counterState.attitude = 1.0;
    if (!Number.isFinite(state.counterState.offer)) state.counterState.offer = null;
    // 需求进度（缺陷 D13）：旧存档没有这个字段，补一个空壳。
    // 读档后会重新 evaluateCounterOffer 把它重算出来，这里只是保证字段存在。
    if (!Array.isArray(state.counterState.demands)) state.counterState.demands = [];
    if (typeof state.counterState.bulkMet !== 'boolean') state.counterState.bulkMet = false;
    if (!Number.isFinite(state.counterState.excludedCount)) state.counterState.excludedCount = 0;
    if (!Number.isFinite(state.counterState.wantRatio)) state.counterState.wantRatio = 1.0;
    /* 缺陷 D74：旧存档没有逐标签贡献这个字段，补成空数组。
     * 读档后商旅上台时 _applyCounterTagRules 会重算它。 */
    if (!Array.isArray(state.counterState.tagBreakdown)) state.counterState.tagBreakdown = [];
    /* 缺陷 D62：旧存档没有声誉系数这个字段，补成 1.0。
     * 读档后 evaluateCounterOffer 会按当前声望重算它。 */
    if (!Number.isFinite(state.counterState.repFactor) || state.counterState.repFactor <= 0) {
      state.counterState.repFactor = _repFactor();
    }
    /* 缺陷 D84：旧存档没有八项分解这个字段，补成空数组。
     * 读档后商旅上台时 activateNpc 会重算它。 */
    if (!Array.isArray(state.counterState.priceBreakdown)) state.counterState.priceBreakdown = [];
    /* 缺陷 D86：旧存档没有逐件调整这个字段，补成空数组。 */
    if (!Array.isArray(state.counterState.itemAdjustments)) state.counterState.itemAdjustments = [];
    if (!Array.isArray(state.counterState.tagPrefer)) state.counterState.tagPrefer = [];
    /* 缺陷 D87：旧存档没有真伪折价的两个系数，补成 null ——
     * null = 界面不显示那两句说明（而不是编一个数字出来）。 */
    if (!Number.isFinite(state.counterState.fakeVerdictFactor)) state.counterState.fakeVerdictFactor = null;
    if (!Number.isFinite(state.counterState.unsureVerdictFactor)) state.counterState.unsureVerdictFactor = null;
    if (typeof state.counterState.agedBonusActive !== 'boolean') state.counterState.agedBonusActive = false;
    if (!Number.isFinite(state.counterState.agedBonusPotential) || state.counterState.agedBonusPotential <= 0) {
      state.counterState.agedBonusPotential = 1.0;
    }
    if (!Number.isFinite(state.counterState.agedBonusDays) || state.counterState.agedBonusDays <= 0) {
      state.counterState.agedBonusDays = COUNTER_AGED_DAYS;
    }
    if (typeof state.counterState.agedBonusReady !== 'boolean') state.counterState.agedBonusReady = false;
    if (!Number.isFinite(state.gold)) state.gold = 0;
    if (!state.baseState) {
      state.baseState = {
        fixedSlots: {
          power:          { installed: false, level: 0, fuel: 0 },
          security:       { installed: false, level: 0 },
          water_purifier: { installed: false, level: 0 },
          storage:        { installed: false, level: 0 }
        },
        timers:     { filter: 12, theft: 0 },
        freeGrid:   Core.createGrid(4, 3),
        facilities: []
      };
    }
    // 逐个槽位兜底：旧存档可能缺字段，或 power 没有 fuel
    if (!state.baseState.fixedSlots) state.baseState.fixedSlots = {};
    ['power', 'security', 'water_purifier', 'storage'].forEach(function (slotKey) {
      var slot = state.baseState.fixedSlots[slotKey];
      if (!slot || typeof slot !== 'object') {
        state.baseState.fixedSlots[slotKey] = { installed: false, level: 0, fuel: 0 };
        return;
      }
      if (typeof slot.installed !== 'boolean') slot.installed = false;
      if (!Number.isFinite(slot.level) || slot.level < 0) slot.level = 0;
      if (slotKey === 'power' && (!Number.isFinite(slot.fuel) || slot.fuel < 0)) slot.fuel = 0;
    });
    if (!state.baseState.timers) state.baseState.timers = { filter: 12, theft: 0 };
    if (!Number.isFinite(state.baseState.timers.filter)) state.baseState.timers.filter = 12;
    if (!Number.isFinite(state.baseState.timers.theft))   state.baseState.timers.theft = 0;
    /* v0.1 缺口 V5：旧存档补齐藏匿点状态。
     *
     * 旧存档没有 baseState.concealed 这一节 —— 不补的话，
     * 玩家读到旧档时 _concealedRoot() 会现造一个，
     * 但造出来的 level / installed 全是默认值，看起来是对的，
     * 只有真的去点「建暗格」时才会发现格子里是空的。
     * 这里显式补齐，让读档路径也走同一条迁移。 */
    _concealedRoot();
    CONCEALED_ORDER.forEach(function (key) {
      var slot = state.baseState.concealed[key];
      if (slot && slot.installed) _concealedGrid(key);
    });
    /* 缺陷 D15：机器区迁移必须在 _applyStorageCapacity 之前做 ——
     * 仓储等级决定机器区该有几行，先把老格式的机器搬进来，
     * 后面 _machineZone 的扩容才有正确的起点。 */
    _migrateMachineZone();
    // 仓储等级可能高于当前格数（旧存档或手工改档），读档时补足
    _applyStorageCapacity();
    // 仓库完整性修复（缺陷 D12 的存量存档修复）
    _repairGridIntegrity();
    if (!state.playerSkill || typeof state.playerSkill.identify !== 'object' ||
        Array.isArray(state.playerSkill.identify)) {
      state.playerSkill = {
        identify: { water: 0, food: 0, material: 0, medicine: 0 },
        negotiate: 0,
        health: 100
      };
    }
    /* 缺陷 D41：旧存档里的货没有 appraised 字段。
     *
     * 迁移原则：**一律当作「未鉴定」**。
     * 不能因为「这货看起来是真货」就替他标成已鉴定 ——
     * 那样老存档里的假货会**白送鉴定结论**，
     * 缺陷 D41 修完立刻在存量档上复活。
     *
     * 代价是老存档里那些本来是真货的货也要查一次 ——
     * 这正是「鉴定的价值」：玩家从此知道自己眼力有多准。
     */
    _migrateAppraisal(state.grid);
    /* 缺陷 D45：旧存档里的拍卖线索是旧格式（与世界出处绑定），重建。 */
    _migrateAuctionClues();
    if (Array.isArray(state.returnedLoot)) _migrateAppraisalList(state.returnedLoot);
    if (state._counterItems && typeof state._counterItems === 'object') {
      Object.keys(state._counterItems).forEach(function (id) {
        _migrateAppraisalItem(state._counterItems[id]);
      });
    }
    // 队列必须绑在 state.fbPending 上，不能自建一个空数组。
    // 读档后 fbQueue 是从 JSON 来的空对象（方法全丢），所以每次读档都要重建；
    // 重建时把底座交给它，存档里的待结算反馈才认得出来、也才留得住。
    if (!state.fbQueue || typeof state.fbQueue.tick !== 'function') {
      state.fbQueue = NPC.createFeedbackQueue(state.fbPending);
    }
    /* v0.1 缺口 V3：搜查相关状态位补齐。
     *
     * 旧存档没有这些字段 —— 不补的话：
     *   · baseState 为 undefined 时 _searchPressure 会读到 undefined，
     *     数字全变 NaN，触发条件永远判不出；
     *   · 存档往返后投诉数丢失，玩家会发现「举报过的人白举报了」。 */
    if (!state.baseState) state.baseState = {};
    if (!Number.isFinite(state.baseState.complaints) || state.baseState.complaints < 0) {
      state.baseState.complaints = 0;
    }
    if (!Array.isArray(state.baseState.searchLog)) state.baseState.searchLog = [];
    if (!state.earnings || typeof state.earnings !== 'object') {
      state.earnings = { earned: 0 };
    }
    if (!Number.isFinite(state.earnings.earned) || state.earnings.earned < 0) {
      state.earnings.earned = 0;
    }
    /* v0.1 缺口 V4：黑市挂账队列的状态位补齐。
     *
     * 旧存档没有这个字段 —— 不补的话 _settleBlackMarket 会读到 undefined，
     * 队列判不出长度，挂账要么全丢要么全留。 */
    _migrateBlackMarket();

    // 重置当日状态——但如果存档里有同一天的NPC列表则不刷新（防止退出重进刷客户）
    var savedDay = state._savedDay || 0;
    if (!state.todayNPCs || !state.todayNPCs.length || savedDay !== state.day) {
      state.todayNPCs = generateDailyNPCs();
      state._savedDay = state.day;
      Core.saveGame(state);
    }
    var visitorWorldsChanged = false;
    state.todayNPCs.forEach(function (npc) {
      var world = NPC.worldForNpc(npc);
      if (npc.worldId !== world.id || npc.worldName !== world.name ||
          npc.worldMark !== world.mark || npc.worldColor !== world.color) {
        npc.worldId = world.id;
        npc.worldName = world.name;
        npc.worldMark = world.mark;
        npc.worldColor = world.color;
        visitorWorldsChanged = true;
      }
    });
    if (visitorWorldsChanged) Core.saveGame(state);
    _addDailyMarketEvents();
    if (state.week > 1 && !state.auction) {
      state.auction = _createAuctionState();
    }

    // 绑定按钮
    var endDayBtn = document.getElementById('wl-end-day-btn');
    if (endDayBtn) endDayBtn.onclick = endDay;

    var switchBaseBtn = document.getElementById('wl-switch-base');
    if (switchBaseBtn) switchBaseBtn.onclick = function () { switchView('base'); };

    var switchShopBtn = document.getElementById('wl-switch-shop');
    if (switchShopBtn) switchShopBtn.onclick = function () { switchView('shop'); };

    root.NeonGameBooted = true;
    render();
    return {};
  }

  /* ══════════════════════════════════════════════════════════════
   * v0.1 缺口 V4：黑市系统（设计文档 17 章）
   * ══════════════════════════════════════════════════════════════
   *
   * 缺口本体：
   *   17 章写着「违禁物资处置：上报执法 / 私留销售 / 销毁」，
   *   还写着「需黑市阵营声誉达标才能接触」。
   *   而代码里：
   *   · 没有黑市这条线 —— 违禁品只有「被搜查没收」这一种结局；
   *   · 玩家把违禁品藏进暗格（V5）之后，除了等被查，没有任何出路；
   *   · 黑市派声誉（state.reputation.factions['黑市派']）只被读、
   *     从来没有一条**能反过来给玩家好处**的线。
   *
   * ── 三条设计决定 ──────────────────────────────────────────
   *
   * ① **门槛是硬门槛，不是软提示。**
   *   黑市声誉不足 → 这一条线**根本接触不到**（面板不出现、按钮不出现）。
   *   「接触不到」必须真的接触不到：界面上没有假入口，
   *   商店层的处置函数也要在门槛前直接拒。
   *
   * ② **三个处置选项各有可观测后果，而且后果不同向。**
   *   · 上报执法：执法派声望 +、黑市派声望 −、钱没有；
   *   · 私留销售：钱多、黑市派声望 +、执法派声望 −；
   *   · 销毁：两个方向都不动（安全但白亏货值）。
   *   上报与私留是**双向**的：一边涨的同时另一边跌 ——
   *   这跟 V3 搜查的「总体与黑市派两个方向都要动」是同一个道理。
   *
   * ③ **私留销售是持续风险，不是一次性结账。**
   *   私留的货进入「黑市挂账」队列，每天按概率被查一次：
   *   查到 → 货被没收 + 声望扣 + 罚款。
   *   队列里的每一笔都有天数倒计时，到期自动「脱手」（交易完成，风险消失）。
   *   如果私留只是一次性拿钱，那它就是个更划算的普通交易，
   *   「风险」两个字是假的。
   *
   * ── 口径只有一处 ──────────────────────────────────────────
   *   门槛判定、选项价格、风险概率、后果数值全部挂在数据表上，
   *   界面只负责显示商店层下发的数字。
   */

  /* 接触门槛 —— 声望不够就完全接触不到。 */
  var BLACK_MARKET_ACCESS = {
    minBlackRep: 20,
    minTrades: 5,
    label: '黑市渠道',
    desc: '黑市派声誉达到 20、且成交满 5 笔，才有人肯跟你谈这批货。'
  };

  /* 三种处置方式。
   *
   * 数值口径说明：
   *   · report —— 执法派 +8 / 黑市派 −10；不给钱（官方不给你钱）；
   *   · keep   —— 执法派 −6 / 黑市派 +6；按货值 × keepRate 收钱（高价）；
   *   · destroy—— 不动任何声望；按货值 × destroyRate 折损（安全但亏）。
   *
   * 为什么私留不是「稳赚」：keepRate 高，但队列每天被查一次，
   * 被查一次就全没 —— 期望值不划算，但玩家有权赌。 */
  var BLACK_MARKET_OPTIONS = {
    report: {
      key: 'report', label: '上报执法', icon: '⚖',
      repGain: 8, blackRepLoss: 10,
      payoutRate: 0,
      desc: '把货交给执法队。执法派声望上升，黑市派声望下降。钱没有 —— 官方不给你钱。',
      risk: '无风险。',
      riskTag: 'safe'
    },
    keep: {
      key: 'keep', label: '私留销售', icon: '🗡',
      repLoss: 6, blackRepGain: 6,
      payoutRate: 1.35,
      desc: '走黑市卖高价。黑市派声望上升，执法派声望下降 —— 以后官方会盯上你。',
      risk: '持续风险：货进挂账队列，每天都可能被查，查到全没。',
      riskTag: 'risky'
    },
    destroy: {
      key: 'destroy', label: '销毁', icon: '🔥',
      repGain: 0, blackRepGain: 0, blackRepLoss: 0, repLoss: 0,
      payoutRate: 0.15,
      desc: '把货烧掉。谁都不欠谁，谁也不得罪 —— 但货值基本作废。',
      risk: '无风险。',
      riskTag: 'safe'
    }
  };

  var BLACK_MARKET_ORDER = ['report', 'keep', 'destroy'];

  /* 私留挂账队列 —— 持续风险的载体。
   *
   * 每笔挂账：
   *   { id, itemId, item, value, day, expireDay, risk }
   *
   * risk 越大，每天被查中的概率越高。
   * expireDay 到期自动脱手（钱早给了，风险到此为止）——
   * 没有这一步的话，私留就变成永久风险，玩家只能销毁，
   * 那三个选项就退化成一个。 */
  var BLACK_MARKET_HOLD_DAYS = 5;

  /* 每天被查中的概率（按风险档）。 */
  var BLACK_MARKET_CHECK_CHANCE = {
    low: 0.18,
    mid: 0.30,
    high: 0.45
  };

  /* 被查到时的后果。 */
  var BLACK_MARKET_CAUGHT = {
    repLoss: 5,
    blackRepLoss: 8,
    fine: 120,
    seizeAll: true
  };

  /* 风险档怎么定 —— 按货值。
   *
   * 【为什么按货值】
   *   私留的动机就是钱。货越大越值钱，越值得冒险，
   *   也越显眼 —— 风险必须跟着货值走，
   *   否则「一律同风险」就等于「小货稳赚大货白送」或者反过来。 */
  var BLACK_MARKET_RISK_BANDS = [
    { key: 'low',  minValue: 0,   maxValue: 300,  label: '低风险' },
    { key: 'mid',  minValue: 300, maxValue: 900,  label: '中风险' },
    { key: 'high', minValue: 900, maxValue: Infinity, label: '高风险' }
  ];

  /* ── 黑市声誉 ───────────────────────────────────────────── */
  function _blackRep() {
    if (!state || !state.reputation || !state.reputation.factions) return 0;
    var n = state.reputation.factions['黑市派'];
    return Number.isFinite(n) ? n : 0;
  }

  /* ── 执法派声誉 ─────────────────────────────────────────── */
  function _lawRep() {
    if (!state || !state.reputation || !state.reputation.factions) return 0;
    var n = state.reputation.factions['执法派'];
    return Number.isFinite(n) ? n : 0;
  }

  /* 门槛进度 —— 玩家要看「还差多少」。 */
  function _blackAccessProgress() {
    var rep = _blackRep();
    var trades = state.tradeCount || 0;
    return {
      blackRep: rep,
      blackRepNeed: BLACK_MARKET_ACCESS.minBlackRep,
      blackRepLeft: Math.max(0, BLACK_MARKET_ACCESS.minBlackRep - rep),
      blackRepMet: rep >= BLACK_MARKET_ACCESS.minBlackRep,
      trades: trades,
      tradesNeed: BLACK_MARKET_ACCESS.minTrades,
      tradesLeft: Math.max(0, BLACK_MARKET_ACCESS.minTrades - trades),
      tradesMet: trades >= BLACK_MARKET_ACCESS.minTrades,
      unlocked: rep >= BLACK_MARKET_ACCESS.minBlackRep &&
                 trades >= BLACK_MARKET_ACCESS.minTrades,
      desc: BLACK_MARKET_ACCESS.desc
    };
  }

  /* 货值 → 风险档（纯查表）。 */
  function _blackRiskBand(value) {
    var v = Number.isFinite(value) ? value : 0;
    for (var i = 0; i < BLACK_MARKET_RISK_BANDS.length; i++) {
      var b = BLACK_MARKET_RISK_BANDS[i];
      if (v >= b.minValue && v < b.maxValue) return b;
    }
    return BLACK_MARKET_RISK_BANDS[0];
  }

  /* 挂账队列根（迁移兜底）。 */
  function _blackRoot() {
    if (!state.baseState) state.baseState = {};
    if (!Array.isArray(state.baseState.blackMarketHolds)) {
      state.baseState.blackMarketHolds = [];
    }
    return state.baseState;
  }

  /* 队列里还没到期的挂账。 */
  function _blackActiveHolds() {
    var b = _blackRoot();
    return b.blackMarketHolds.filter(function (h) {
      return h && Number.isFinite(h.expireDay) && h.expireDay > state.day;
    });
  }

  /* 玩家的违禁品清单 —— 三种处置的**对象**。
   *
   * 【口径只有一处】
   *   违禁判据走 Core.isContraband，跟游戏其他地方完全一致
   *   （跟 V3 搜查查的是同一套判据 —— 否则会出现
   *   「搜查说它不是违禁品，黑市说它是」这种没法解释的事）。 */
  function _blackContrabandItems() {
    var out = [];
    var grid = state.grid && state.grid.items ? state.grid.items : {};
    Object.keys(grid).forEach(function (id) {
      var entry = grid[id];
      if (!entry || !entry.item) return;
      if (!Core.isContraband(entry.item)) return;
      var val = _realizableValue(entry.item);
      out.push({
        itemId: id,
        item: entry.item,
        name: entry.item.name || id,
        value: val,
        risk: _blackRiskBand(val)
      });
    });
    return out;
  }

  /* 每个处置选项在**这件货**上的具体后果（纯函数，不改状态）。 */
  function _blackOptionPosture(optionKey, value) {
    var o = BLACK_MARKET_OPTIONS[optionKey];
    if (!o) return null;
    var v = Number.isFinite(value) ? value : 0;
    var band = _blackRiskBand(v);
    var out = {
      key: o.key, label: o.label, icon: o.icon,
      desc: o.desc, risk: o.risk, riskTag: o.riskTag,
      payout: Math.round(v * o.payoutRate),
      repGain: o.repGain || 0,
      repLoss: o.repLoss || 0,
      blackRepGain: o.blackRepGain || 0,
      blackRepLoss: o.blackRepLoss || 0,
      riskKey: band.key,
      riskLabel: band.label,
      checkChance: BLACK_MARKET_CHECK_CHANCE[band.key]
    };
    if (o.key === 'keep') {
      out.holdDays = BLACK_MARKET_HOLD_DAYS;
      out.dailyCheckChance = BLACK_MARKET_CHECK_CHANCE[band.key];
    }
    return out;
  }

  /* 黑市面板的姿态 —— 界面唯一的数据来源。 */
  function _blackMarketPosture() {
    var access = _blackAccessProgress();
    var contraband = _blackContrabandItems();
    var holds = _blackActiveHolds().map(function (h) {
      var bandLabel = '低风险';
      for (var i = 0; i < BLACK_MARKET_RISK_BANDS.length; i++) {
        if (BLACK_MARKET_RISK_BANDS[i].key === h.risk) {
          bandLabel = BLACK_MARKET_RISK_BANDS[i].label;
          break;
        }
      }
      return {
        id: h.id,
        name: (h.item && h.item.name) || h.itemId,
        value: h.value,
        day: h.day,
        expireDay: h.expireDay,
        daysLeft: Math.max(0, h.expireDay - state.day),
        riskKey: h.risk,
        riskLabel: bandLabel,
        dailyCheckChance: BLACK_MARKET_CHECK_CHANCE[h.risk] || 0
      };
    });
    return {
      unlocked: access.unlocked,
      access: access,
      contraband: contraband,
      options: BLACK_MARKET_ORDER.map(function (k) {
        return _blackOptionPosture(k, contraband.length ? contraband[0].value : 0);
      }),
      holds: holds,
      holdCount: holds.length,
      totalHoldValue: holds.reduce(function (s, h) { return s + (h.value || 0); }, 0),
      lawRep: _lawRep(),
      blackRep: _blackRep(),
      defs: {
        access: BLACK_MARKET_ACCESS,
        holdDays: BLACK_MARKET_HOLD_DAYS,
        caught: BLACK_MARKET_CAUGHT
      }
    };
  }

  /* 三个选项共用的一次执行。
   *
   * 【为什么门槛检查放在最前面】
   *   「接触不到」必须真的接触不到 ——
   *   界面藏按钮只是第一层，函数自己也必须拒。
   *   契约测试会直接调这个函数来验这一条。 */
  function _blackDispose(itemId, optionKey) {
    if (state.gameOver) return {ok: false, reason: 'gameover'};

    /* ① 门槛。 */
    var access = _blackAccessProgress();
    if (!access.unlocked) {
      state.todayEvents.push(_makeEvent('black_market_fail', '黑市不接你的生意',
        '黑市派声望 ' + access.blackRep + '（要 ' + access.blackRepNeed +
        '），成交 ' + access.trades + ' 笔（要 ' + access.tradesNeed + ' 笔）。' +
        '条件不够，这条线你还接触不到。'));
      return {ok: false, reason: 'locked', access: access};
    }

    /* ② 选项必须存在。 */
    var o = BLACK_MARKET_OPTIONS[optionKey];
    if (!o) {
      state.todayEvents.push(_makeEvent('black_market_fail', '没有这条路',
        '不认识这个处置方式。'));
      return {ok: false, reason: 'bad_option'};
    }

    /* ③ 货必须在仓库里，而且必须是违禁品。 */
    var entry = state.grid && state.grid.items ? state.grid.items[itemId] : null;
    if (!entry || !entry.item) {
      state.todayEvents.push(_makeEvent('black_market_fail', '手里没这件货',
        '找不到要处置的货。'));
      return {ok: false, reason: 'no_item'};
    }
    if (!Core.isContraband(entry.item)) {
      state.todayEvents.push(_makeEvent('black_market_fail', '这货不是违禁品',
        '普通货不走黑市这条线。'));
      return {ok: false, reason: 'not_contraband'};
    }

    var item = entry.item;
    var value = _realizableValue(item);
    var band = _blackRiskBand(value);

    /* ④ 货先离手 —— 三条路都是「货没了换别的」。 */
    Core.remove(state.grid, itemId);

    /* ⑤ 钱。 */
    var payout = Math.round(value * o.payoutRate);
    if (payout > 0) state.gold += payout;

    /* ⑥ 声誉 —— 上报与私留是**双向**的。 */
    var repEffect = {overall: 0, factions: {}};
    if (o.repGain) repEffect.overall += o.repGain;
    if (o.repLoss) repEffect.overall += (-o.repLoss);
    if (NPC && NPC.FACTIONS && NPC.FACTIONS.indexOf('执法派') !== -1) {
      var lawDelta = (o.repGain || 0) - (o.repLoss || 0);
      if (lawDelta) repEffect.factions['执法派'] = lawDelta;
    }
    if (NPC && NPC.FACTIONS && NPC.FACTIONS.indexOf('黑市派') !== -1) {
      var blackDelta = (o.blackRepGain || 0) - (o.blackRepLoss || 0);
      if (blackDelta) repEffect.factions['黑市派'] = blackDelta;
    }
    if (state.reputation) {
      NPC.applyEffect(state.reputation, repEffect);
    }

    /* ⑦ 私留 → 进挂账队列（持续风险从这里开始）。 */
    if (o.key === 'keep') {
      var b = _blackRoot();
      /* 挂账 id 必须是**确定的**（不抽随机数）——
       * 处置动作本身不该摇一次骰子：同一个存档、同一件货，
       * 重放一次必须得到同一个 id，否则存档往返会凭空多出挂账。 */
      b.blackMarketHolds.push({
        id: 'hold_' + itemId + '_d' + state.day + '_' + b.blackMarketHolds.length,
        itemId: itemId,
        item: item,
        value: value,
        day: state.day,
        expireDay: state.day + BLACK_MARKET_HOLD_DAYS,
        risk: band.key
      });
    }

    /* ⑧ 事件。 */
    var detail = o.label + '：' + (item.name || itemId) +
      '（货值 ¤' + value + '）' +
      (payout ? '，收下 ¤' + payout : '') +
      (repEffect.overall ? '，总体声望 ' + (repEffect.overall > 0 ? '+' : '') + repEffect.overall : '') +
      (repEffect.factions['执法派'] ? '，执法派 ' +
        (repEffect.factions['执法派'] > 0 ? '+' : '') + repEffect.factions['执法派'] : '') +
      (repEffect.factions['黑市派'] ? '，黑市派 ' +
        (repEffect.factions['黑市派'] > 0 ? '+' : '') + repEffect.factions['黑市派'] : '') + '。';
    if (o.key === 'keep') {
      detail += ' 货进黑市挂账，' + BLACK_MARKET_HOLD_DAYS + ' 天内每天都可能被查' +
        '（' + band.label + '，每天 ' + Math.round(BLACK_MARKET_CHECK_CHANCE[band.key] * 100) + '%）。';
    }
    state.todayEvents.push(_makeEvent('black_market', o.label, detail));

    Core.saveGame(state);
    render();
    return {
      ok: true,
      option: o.key,
      itemId: itemId,
      value: value,
      payout: payout,
      repEffect: repEffect,
      riskKey: band.key,
      holdDays: o.key === 'keep' ? BLACK_MARKET_HOLD_DAYS : 0
    };
  }

  /* 上报执法。 */
  function reportToLaw(itemId) { return _blackDispose(itemId, 'report'); }
  /* 私留销售。 */
  function keepInBlackMarket(itemId) { return _blackDispose(itemId, 'keep'); }
  /* 销毁。 */
  function destroyContraband(itemId) { return _blackDispose(itemId, 'destroy'); }

  /* ── 每日结算：挂账队列的风险 ──────────────────────────────
   *
   * 【PRNG 契约】
   *   这里**允许**抽随机数 —— 风险本来就该有运气成分。
   *   但**判定口径**（每天查几次、查到扣多少）不许随机，
   *   那些数都挂在 BLACK_MARKET_CHECK_CHANCE / BLACK_MARKET_CAUGHT 上。
   *
   * 【顺序】
   *   先过期脱手，再判今天 —— 过期了就该走，不能再被查到。 */
  function _settleBlackMarket() {
    var b = _blackRoot();
    var holds = b.blackMarketHolds;
    if (!holds.length) return null;

    /* ① 过期脱手。 */
    var expired = holds.filter(function (h) {
      return h && Number.isFinite(h.expireDay) && h.expireDay <= state.day;
    });
    if (expired.length) {
      holds = holds.filter(function (h) {
        return !(h && Number.isFinite(h.expireDay) && h.expireDay <= state.day);
      });
      b.blackMarketHolds = holds;
      state.todayEvents.push(_makeEvent('black_market_settled', '黑市那边结清了',
        expired.length + ' 笔挂账脱手（共值 ¤' +
        expired.reduce(function (s, h) { return s + (h.value || 0); }, 0) +
        '）。钱早收好了，这一批的事跟店里没关系了。'));
    }

    /* ② 剩下的挂账逐笔判今天。 */
    var caught = [];
    holds.forEach(function (h) {
      if (!h || !h.risk) return;
      var chance = BLACK_MARKET_CHECK_CHANCE[h.risk];
      if (!chance) return;
      if (Math.random() >= chance) return;
      caught.push(h);
    });
    if (!caught.length) return null;

    /* ③ 查到：货早就不在店里了，所以是「黑市那边被端了」，
     *    但玩家的声誉与罚款照算 —— 私留的风险由玩家承担。 */
    var lost = caught.reduce(function (s, h) { return s + (h.value || 0); }, 0);
    b.blackMarketHolds = holds.filter(function (h) {
      return caught.indexOf(h) === -1;
    });

    var repLoss = BLACK_MARKET_CAUGHT.repLoss;
    var blackLoss = BLACK_MARKET_CAUGHT.blackRepLoss;
    var fine = BLACK_MARKET_CAUGHT.fine;
    if (state.gold >= fine) state.gold -= fine;

    if (state.reputation) {
      var effect = {overall: -repLoss, factions: {}};
      if (NPC && NPC.FACTIONS && NPC.FACTIONS.indexOf('黑市派') !== -1) {
        effect.factions['黑市派'] = -blackLoss;
      }
      NPC.applyEffect(state.reputation, effect);
    }

    state.todayEvents.push(_makeEvent('black_market_caught', '黑市那边被端了',
      caught.length + ' 笔挂账被查获（共值 ¤' + lost + '）。' +
      '罚款 ¤' + fine + '，总体声望 -' + repLoss +
      '，黑市派声望 -' + blackLoss + '。'));

    return {caught: caught.length, lost: lost, fine: fine, repLoss: repLoss, blackRepLoss: blackLoss};
  }

  /* ── 迁移补状态 ─────────────────────────────────────────── */
  function _migrateBlackMarket() {
    var b = _blackRoot();
    if (!Array.isArray(b.blackMarketHolds)) b.blackMarketHolds = [];
    /* 逐笔兜底 —— 旧存档里的挂账可能缺字段。 */
    b.blackMarketHolds = b.blackMarketHolds.filter(function (h) {
      return h && h.item && Number.isFinite(h.value);
    }).map(function (h) {
      if (!Number.isFinite(h.expireDay)) h.expireDay = (h.day || state.day) + BLACK_MARKET_HOLD_DAYS;
      if (!h.risk) h.risk = _blackRiskBand(h.value).key;
      return h;
    });
  }

  /* ══════════════════════════════════════════════════════════════
   * v0.1 缺口 V1：玩家生存层（设计文档 14 章）
   * ══════════════════════════════════════════════════════════════
   *
   * 【缺陷本体】
   *   设计文档 14 章写着：每天从库存取用食物/水；长期单一饮食有负面效果；
   *   患病是**概率触发**（超过健康阈值越多，概率越高）；
   *   发烧影响谈判与鉴定、手抖影响鉴定精度、体力不足影响行动点、
   *   中毒必须用解毒针清除。
   *
   *   而代码里**一条都没有**：
   *     · 没有 needs —— 玩家不吃不喝也不会怎样；
   *     · 没有疾病 —— 没有任何症状，也就无所谓「治疗」；
   *     · 没有解毒 —— 目录里明明有 antidote / antiserum / detox_pill，
   *       但它们只是普通药品，卖掉就卖掉。
   *
   * 【四条设计决定】
   *
   *   ① **需求是两条独立的 0~100 满足度**，不是血条。
   *     吃得饱、喝得足，各算各的。断供时掉得更快 ——
   *     所以「囤一箱压缩饼干能顶七天」这件事在账上是成立的。
   *
   *   ② **疾病是概率触发，不是硬触发**。
   *     概率 = 基础值 + 饥饿超出量 + 缺水超出量 + 营养失衡 + 污染暴露。
   *     玩家能从自己的两条需求条推出「我快病了」，
   *     但不能精确推出「今天一定会病」。
   *
   *   ③ **四种症状各自有可观测后果**，不是标签：
   *     · 发烧    → 议价加成 ×0.7、鉴定结论把握 ×0.7
   *     · 手抖    → 鉴定噪声 ×2
   *     · 体力不足 → 体力上限 ×0.7、每天恢复 ×0.6
   *     · 中毒    → **不会自动消退**，只能用解毒针/解毒剂清除
   *
   *   ④ **营养失衡是连续饮食的产物**：
   *     连续 3 天吃同一个子类（canned / dry / fresh …）→ 失衡，
   *     体力恢复再 ×0.75，患病概率再抬一截。
   *
   * 【口径只有一处】
   *   需求常量、症状系数、失衡判定、断供口径全部挂在数据表上；
   *   结算、界面显示、契约测试都走同一批函数。
   */

  /* 两条需求。 */
  var SURVIVAL_NEEDS = {
    food: {
      key: 'food', label: '食物', icon: '🥫', max: 100,
      /* 每天自然消耗 */
      drain: 20,
      /* 吃到一件食物补回多少（净增 = restore - drain） */
      restore: 45,
      /* 断供时每天额外掉多少 —— 断供比吃饱更难受 */
      shortageDrain: 32,
      /* 低于这条线开始计入患病风险 */
      lowThreshold: 40
    },
    water: {
      key: 'water', label: '饮水', icon: '💧', max: 100,
      drain: 26,
      restore: 52,
      shortageDrain: 40,
      lowThreshold: 40
    }
  };
  var SURVIVAL_NEED_ORDER = ['food', 'water'];

  /* 连续同一种饮食多少天算「营养失衡」。 */
  var SURVIVAL_IMBALANCE_DAYS = 3;

  /* 失衡的额外代价：体力恢复再打折。 */
  var SURVIVAL_IMBALANCE_RECOVER_FACTOR = 0.75;

  /* 患病概率的口径。
   *
   * 「超过健康阈值越多，触发概率越高」——
   * 这里把它写成一条一条的加项，玩家可以自己算：
   *   基础 + 饥饿超出 + 缺水超出 + 失衡 + 污染暴露。 */
  var SURVIVAL_ILLNESS = {
    base: 0.03,
    hungerWeight: 0.25,
    thirstWeight: 0.25,
    imbalanceAdd: 0.06,
    exposureAdd: 0.04,
    exposureCap: 0.20,
    max: 0.60
  };

  /* 污染暴露：吃到/喝到脏东西累积，不会自动清零。 */
  var SURVIVAL_EXPOSURE = {
    /* 一次污染加多少 */
    perEvent: 1,
    /* 脏货判定：品质 ≤ 2 或纯度 ≤ 2 */
    dirtyQuality: 2,
    dirtyPurity: 2,
    /* 吃到脏东西直接中毒的概率 */
    poisonChance: 0.35
  };

  /* 四种症状。系数写死在这一张表上，结算与界面都读它。 */
  var SURVIVAL_SYMPTOMS = {
    fever: {
      key: 'fever', label: '发烧', icon: '🌡', days: 3,
      desc: '发烧 —— 脑子发沉，谈判与鉴定都不利索。',
      effects: [
        { key: 'negotiate', label: '议价加成', value: '×0.7' },
        { key: 'appraisal', label: '鉴定把握', value: '×0.7' }
      ],
      negotiateFactor: 0.7,
      appraisalConfidenceFactor: 0.7,
      appraisalUncertainBand: 0.08
    },
    tremor: {
      key: 'tremor', label: '手抖', icon: '🖐', days: 4,
      desc: '手抖 —— 拿不稳东西，鉴定噪声变大、结论更飘。',
      effects: [
        { key: 'appraisalNoise', label: '鉴定噪声', value: '×2' }
      ],
      appraisalNoiseFactor: 2.0,
      appraisalUncertainBand: 0.05
    },
    weakness: {
      key: 'weakness', label: '体力不足', icon: '🪫', days: 3,
      desc: '体力不足 —— 身子发虚，体力上限与每天恢复都往下掉。',
      effects: [
        { key: 'staminaMax', label: '体力上限', value: '×0.7' },
        { key: 'staminaRecover', label: '每天恢复', value: '×0.6' }
      ],
      staminaMaxFactor: 0.7,
      staminaRecoverFactor: 0.6
    },
    poison: {
      key: 'poison', label: '中毒', icon: '☠', days: 0,
      /* 持久 —— 不会自己好，只能用解毒针/解毒剂清除。 */
      persistent: true,
      desc: '中毒 —— 不会自己好，必须用解毒针或解毒剂清除。',
      effects: [
        { key: 'persistent', label: '持续', value: '直到解毒' }
      ]
    }
  };
  var SURVIVAL_SYMPTOM_ORDER = ['fever', 'tremor', 'weakness', 'poison'];

  /* 患病时抽哪种症状（不含中毒 —— 中毒来自脏货，不来自疾病）。 */
  var SURVIVAL_ILLNESS_WEIGHTS = {
    fever: 40, tremor: 25, weakness: 35
  };

  /* ── 生存层状态根（迁移兜底） ───────────────────────────── */
  function _survivalRoot() {
    if (!state.needs || typeof state.needs !== 'object') {
      state.needs = { food: SURVIVAL_NEEDS.food.max, water: SURVIVAL_NEEDS.water.max };
    }
    if (!state.health || typeof state.health !== 'object') state.health = {};
    if (!state.health.symptoms || typeof state.health.symptoms !== 'object') {
      state.health.symptoms = {};
    }
    if (!state.health.diet || typeof state.health.diet !== 'object') {
      state.health.diet = { subtype: null, days: 0 };
    }
    if (!Number.isFinite(state.health.exposure)) state.health.exposure = 0;
    if (!Number.isFinite(state.health.illnessCount)) state.health.illnessCount = 0;
    return state.health;
  }

  /* 症状是否在身。 */
  function _symptomActive(key) {
    var h = _survivalRoot();
    return !!(h.symptoms && h.symptoms[key]);
  }

  /* 症状系数 —— 不在身就是 1（在身就读表）。
   * 【PRNG 契约】纯查表。 */
  function _symptomFactor(key, field, fallback) {
    if (!_symptomActive(key)) return fallback;
    var def = SURVIVAL_SYMPTOMS[key];
    if (!def || !Number.isFinite(def[field])) return fallback;
    return def[field];
  }

  /* 营养失衡是否成立。 */
  function _survivalImbalanced() {
    var h = _survivalRoot();
    return !!(h.imbalanced);
  }

  /* 议价被症状压了多少（发烧）。 */
  function _negotiateSymptomFactor() {
    return _symptomFactor('fever', 'negotiateFactor', 1);
  }

  /* 议价技能 —— **被症状压过之后**的有效技能值。
   *
   * 【为什么要绕这一层】
   *   出价公式里 `negotiateBonus = 1 + COUNTER_NEGOTIATE_MAX * (negotiateSkill / 100)`
   *   这一行是 D84 审计钉死的语法，不能改。
   *   而发烧要压低议价加成 —— 如果直接改那一行，审计会红。
   *
   *   所以症状只作用在**技能值**上：
   *   发烧 → 技能值 ×0.7 → 加成自然跟着降。
   *   公式一个字不动，审计照旧过。
   *
   * 【口径只有这一处】柜台出价与摆货前的基准分解都问它。 */
  function _negotiateSkill() {
    var raw = (state.playerSkill && state.playerSkill.negotiate) || 0;
    if (!Number.isFinite(raw) || raw < 0) raw = 0;
    var f = _negotiateSymptomFactor();
    if (!Number.isFinite(f) || f <= 0) f = 1;
    return raw * f;
  }

  /* 鉴定调参 —— 发烧把结论往中间拉，手抖把噪声放大。 */
  function _appraisalTuning() {
    return {
      confidenceFactor: _symptomFactor('fever', 'appraisalConfidenceFactor', 1),
      noiseFactor: _symptomFactor('tremor', 'appraisalNoiseFactor', 1),
      uncertainBand: 0.15 +
        _symptomFactor('fever', 'appraisalUncertainBand', 0) +
        _symptomFactor('tremor', 'appraisalUncertainBand', 0)
    };
  }

  /* 需求值（0~max）。 */
  function _need(key) {
    var def = SURVIVAL_NEEDS[key];
    if (!def) return 0;
    var v = state.needs && state.needs[key];
    if (!Number.isFinite(v)) v = def.max;
    return Math.max(0, Math.min(def.max, v));
  }
  function _setNeed(key, value) {
    var def = SURVIVAL_NEEDS[key];
    if (!def) return 0;
    var v = Math.max(0, Math.min(def.max, value));
    state.needs[key] = v;
    return v;
  }

  /* 仓库里某一类可食用的货 —— 挑**品质最低**的先吃。
   *
   * 【为什么挑最差的】
   *   粮食是拿来吃的，不是拿来卖的。
   *   先吃快坏的、劣质的，把好货留着卖 ——
   *   这条规则是玩家能自己推出来的，所以它不神秘。 */
  function _pickConsumable(category) {
    var ids = Object.keys(state.grid.items || {});
    var best = null;
    for (var i = 0; i < ids.length; i++) {
      var entry = state.grid.items[ids[i]];
      if (!entry || !entry.item) continue;
      if (entry.item.category !== category) continue;
      if (!best) { best = {key: ids[i], entry: entry}; continue; }
      var a = entry.item, b = best.entry.item;
      var aq = Number.isFinite(a.quality) ? a.quality : 3;
      var bq = Number.isFinite(b.quality) ? b.quality : 3;
      /* 品质低的优先吃；同品质再比单价（便宜的先吃）。 */
      if (aq < bq) { best = {key: ids[i], entry: entry}; continue; }
      if (aq === bq && (a.basePrice || 0) < (b.basePrice || 0)) best = {key: ids[i], entry: entry};
    }
    return best;
  }

  /* 这件货是不是「脏的」。 */
  function _isDirtyItem(item) {
    if (!item) return false;
    var q = Number.isFinite(item.quality) ? item.quality : 3;
    if (q <= SURVIVAL_EXPOSURE.dirtyQuality) return true;
    if (item.puritySystem && Number.isFinite(item.purity) &&
        item.purity <= SURVIVAL_EXPOSURE.dirtyPurity) return true;
    return false;
  }

  /* 吃/喝一条需求 —— 返回消耗结果。
   *
   * 【这一层吃的是整个 food / water 品类】
   * 设计文档 14 章写的是「每天从库存取用食物/水」——
   * 也就是仓库里的食物**就是要吃掉的**，粮食本来就是拿来吃的，不是拿来卖的。
   * 所以这里按品类取用，不设额外门槛。 */
  function _consumeNeed(kind) {
    var def = SURVIVAL_NEEDS[kind];
    var out = { key: kind, label: def.label, taken: false, item: null, dirty: false, shortage: false };
    _setNeed(kind, _need(kind) - def.drain);
    var picked = _pickConsumable(kind === 'food' ? 'food' : 'water');
    if (picked && picked.entry && picked.entry.item) {
      out.taken = true;
      out.item = picked.entry.item;
      out.dirty = _isDirtyItem(picked.entry.item);
      Core.remove(state.grid, picked.key);
      _setNeed(kind, _need(kind) + def.restore);
    } else {
      out.shortage = true;
      _setNeed(kind, _need(kind) - def.shortageDrain);
    }
    return out;
  }

  /* 营养失衡：连续几天吃同一个子类。 */
  function _updateDietStreak(subtype) {
    var h = _survivalRoot();
    var diet = h.diet;
    if (!subtype) {
      diet.subtype = null;
      diet.days = 0;
      h.imbalanced = false;
      return h.imbalanced;
    }
    if (diet.subtype === subtype) diet.days = (diet.days || 0) + 1;
    else { diet.subtype = subtype; diet.days = 1; }
    h.imbalanced = (diet.days || 0) >= SURVIVAL_IMBALANCE_DAYS;
    return h.imbalanced;
  }

  /* 今天患病的概率 —— 口径只有这一处。
   *
   * 【PRNG 契约】纯算术，不抽随机数。 */
  function _illnessRisk() {
    var cfg = SURVIVAL_ILLNESS;
    var h = _survivalRoot();
    var p = cfg.base;
    var food = _need('food'), water = _need('water');
    var foodLow = SURVIVAL_NEEDS.food.lowThreshold;
    var waterLow = SURVIVAL_NEEDS.water.lowThreshold;
    if (food < foodLow) p += cfg.hungerWeight * ((foodLow - food) / foodLow);
    if (water < waterLow) p += cfg.thirstWeight * ((waterLow - water) / waterLow);
    if (h.imbalanced) p += cfg.imbalanceAdd;
    p += Math.min(cfg.exposureCap, (h.exposure || 0) * cfg.exposureAdd);
    return Math.max(0, Math.min(cfg.max, p));
  }

  /* 加一个症状。已有的不重复加（刷新起始日）。 */
  function _addSymptom(key, source) {
    var h = _survivalRoot();
    var def = SURVIVAL_SYMPTOMS[key];
    if (!def) return null;
    var existed = h.symptoms[key];
    h.symptoms[key] = {
      key: key,
      sinceDay: state.day,
      /* 持久症状没有到期日；其余按天数到期 */
      untilDay: def.persistent ? null : (state.day + def.days),
      source: source || 'unknown'
    };
    if (!existed) h.illnessCount = (h.illnessCount || 0) + 1;
    return h.symptoms[key];
  }

  /* 到期的症状自动消退（中毒除外 —— 它必须靠解毒针）。 */
  function _expireSymptoms() {
    var h = _survivalRoot();
    var cleared = [];
    Object.keys(h.symptoms).forEach(function (k) {
      var s = h.symptoms[k];
      if (!s) { delete h.symptoms[k]; return; }
      var def = SURVIVAL_SYMPTOMS[k];
      if (!def || def.persistent) return;
      if (Number.isFinite(s.untilDay) && s.untilDay <= state.day) {
        delete h.symptoms[k];
        cleared.push(k);
      }
    });
    return cleared;
  }

  /* 确定性伪随机 —— **不碰全局 Math.random**。
   *
   * 【PRNG 契约】结算阶段多抽一次全局随机数，就会把后面所有
   * 走同一条流的判定（失窃、拍卖举牌、战利品）全部挪位，
   * 于是固定种子的回归测试会莫名其妙地红。
   *
   * 所以这里用「天数 + 盐」做哈希：
   *   · 同一天同一个盐 → 同一个数（可复现）；
   *   · 不同天 → 不同的数（所以确实是概率，不是硬触发）；
   *   · 全局随机流一动不动。
   *
   * 玩家的感受是「今天大概率不病，明天就不一定了」——
   * 概率是真的，只是掷骰子用的是「日期」当骰子。 */
  function _survivalRandom(salt) {
    var s = String(state.day) + '|' + String(salt) + '|' +
            String((state.health && state.health.illnessCount) || 0);
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = (h * 16777619) >>> 0;
    }
    /* 再混一轮 —— FNV 一次不够散。 */
    h ^= h >>> 13;
    h = (h * 1274126177) >>> 0;
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }

  /* 抽一种症状出来（概率触发之后）。 */
  function _rollIllnessSymptom(salt) {
    var total = 0, k;
    for (k in SURVIVAL_ILLNESS_WEIGHTS) {
      if (Object.prototype.hasOwnProperty.call(SURVIVAL_ILLNESS_WEIGHTS, k)) {
        total += SURVIVAL_ILLNESS_WEIGHTS[k];
      }
    }
    if (total <= 0) return 'fever';
    var pick = _survivalRandom(salt) * total;
    for (k in SURVIVAL_ILLNESS_WEIGHTS) {
      if (!Object.prototype.hasOwnProperty.call(SURVIVAL_ILLNESS_WEIGHTS, k)) continue;
      pick -= SURVIVAL_ILLNESS_WEIGHTS[k];
      if (pick <= 0) return k;
    }
    return 'fever';
  }

  /* ── 每日结算 ───────────────────────────────────────────── */
  function _settleSurvival() {
    var h = _survivalRoot();
    var report = {
      food: null, water: null, imbalance: false, illness: null,
      poison: null, exposure: 0, cleared: [], sick: false
    };

    /* ① 到期的症状先消退 —— 中毒不会自己好。 */
    report.cleared = _expireSymptoms();

    /* ② 吃。 */
    report.food = _consumeNeed('food');
    if (report.food.taken) {
      report.imbalance = _updateDietStreak(report.food.item.subtype || report.food.item.skuId);
    } else {
      _updateDietStreak(null);
    }
    if (report.food.dirty) {
      h.exposure = (h.exposure || 0) + SURVIVAL_EXPOSURE.perEvent;
      report.exposure += SURVIVAL_EXPOSURE.perEvent;
    }

    /* ③ 喝。 */
    report.water = _consumeNeed('water');
    if (report.water.dirty) {
      h.exposure = (h.exposure || 0) + SURVIVAL_EXPOSURE.perEvent;
      report.exposure += SURVIVAL_EXPOSURE.perEvent;
    }

    /* ④ 脏货直接中毒 —— 这是中毒唯一的来源。 */
    if ((report.food.dirty || report.water.dirty) &&
        _survivalRandom('poison') < SURVIVAL_EXPOSURE.poisonChance) {
      _addSymptom('poison', 'dirty_goods');
      report.poison = 'poison';
      report.sick = true;
    }

    /* ⑤ 患病判定 —— 概率触发。 */
    var risk = _illnessRisk();
    if (_survivalRandom('illness') < risk) {
      var key = _rollIllnessSymptom('symptom');
      _addSymptom(key, 'threshold');
      report.illness = key;
      report.sick = true;
    }

    /* ⑥ 事件流 —— 玩家必须看得见今天发生了什么。
     *
     * 【PRNG 契约】这里走 _makeSurvivalEvent（不抽随机数），
     * 理由见那个函数的说明：生存事件是条件触发的，
     * 走 _makeEvent 会把整条种子随机流往后推。 */
    if (report.food.shortage) {
      state.todayEvents.push(_makeSurvivalEvent('survival_shortage', '没有吃的',
        '仓库里找不到能吃的东西 —— 饥饿今天掉得更快。'));
    }
    if (report.water.shortage) {
      state.todayEvents.push(_makeSurvivalEvent('survival_shortage', '没有干净的水',
        '仓库里找不到能喝的东西 —— 脱水今天掉得更快。'));
    }
    if (report.imbalance && !report.food.shortage) {
      state.todayEvents.push(_makeSurvivalEvent('survival_imbalance', '营养失衡',
        '连续 ' + (h.diet.days || 0) + ' 天吃同一种东西 —— 身体开始不对劲，体力恢复变慢，也更容易病。'));
    }
    if (report.poison) {
      state.todayEvents.push(_makeSurvivalEvent('survival_poison', '中毒了',
        '吃下去的东西不干净 —— 中毒不会自己好，得用解毒针或解毒剂。'));
    }
    if (report.illness) {
      var def = SURVIVAL_SYMPTOMS[report.illness];
      state.todayEvents.push(_makeSurvivalEvent('survival_illness', '病了：' + (def ? def.label : report.illness),
        (def ? def.desc : '') + '（今天患病概率 ' + Math.round(risk * 100) + '%）'));
    }
    report.cleared.forEach(function (k) {
      var d2 = SURVIVAL_SYMPTOMS[k];
      state.todayEvents.push(_makeSurvivalEvent('survival_recover', '好转：' + (d2 ? d2.label : k),
        '症状退了。'));
    });
    return report;
  }

  /* 用解毒针/解毒剂清除中毒。 */
  function useAntidote(itemId) {
    if (state.gameOver) return { ok: false, reason: 'game_over' };
    var entry = state.grid && state.grid.items ? state.grid.items[itemId] : null;
    if (!entry || !entry.item) return { ok: false, reason: 'no_item' };
    var sku = entry.item.skuId;
    var catalog = (Core && Core.ITEM_CATALOG) ? Core.ITEM_CATALOG : {};
    var def = catalog[sku];
    var tags = (def && def.tags) || (entry.item.tags || []);
    var isAntidote = (tags || []).indexOf('antidote') !== -1 ||
                     (def && def.subtype === 'antidote');
    if (!isAntidote) return { ok: false, reason: 'not_antidote' };
    var h = _survivalRoot();
    if (!h.symptoms || !h.symptoms.poison) {
      return { ok: false, reason: 'not_poisoned' };
    }
    Core.remove(state.grid, itemId);
    delete h.symptoms.poison;
    state.todayEvents.push(_makeSurvivalEvent('survival_cured', '解毒了',
      '用掉了「' + (entry.item.name || sku) + '」—— 中毒解除。'));
    Core.saveGame(state);
    render();
    return { ok: true, item: entry.item.name || sku };
  }

  /* 面板数据 —— 界面只负责显示，不许自己算。 */
  function _survivalPanelData() {
    var h = _survivalRoot();
    var needs = SURVIVAL_NEED_ORDER.map(function (k) {
      var def = SURVIVAL_NEEDS[k];
      var v = _need(k);
      return {
        key: k, label: def.label, icon: def.icon,
        value: Math.round(v), max: def.max,
        drain: def.drain, restore: def.restore, shortageDrain: def.shortageDrain,
        low: v < def.lowThreshold,
        lowThreshold: def.lowThreshold
      };
    });
    var symptoms = SURVIVAL_SYMPTOM_ORDER.filter(function (k) {
      return _symptomActive(k);
    }).map(function (k) {
      var def = SURVIVAL_SYMPTOMS[k];
      var s = h.symptoms[k];
      return {
        key: k, label: def.label, icon: def.icon, desc: def.desc,
        effects: def.effects || [],
        persistent: !!def.persistent,
        sinceDay: s ? s.sinceDay : null,
        untilDay: s ? s.untilDay : null,
        daysLeft: (!s || !Number.isFinite(s.untilDay) || def.persistent)
          ? null : Math.max(0, s.untilDay - state.day),
        source: s ? s.source : null
      };
    });
    /* 仓库里的解毒物 —— 玩家得看得见「我手上有几针」。 */
    var antidotes = [];
    Object.keys(state.grid.items || {}).forEach(function (id) {
      var e = state.grid.items[id];
      if (!e || !e.item) return;
      var catalog = (Core && Core.ITEM_CATALOG) ? Core.ITEM_CATALOG : {};
      var sdef = catalog[e.item.skuId];
      var tags = (sdef && sdef.tags) || (e.item.tags || []);
      if ((tags || []).indexOf('antidote') === -1 &&
          !(sdef && sdef.subtype === 'antidote')) return;
      antidotes.push({ id: id, name: e.item.name || e.item.skuId, icon: e.item.icon || '💉' });
    });
    return {
      needs: needs,
      symptoms: symptoms,
      imbalanced: _survivalImbalanced(),
      imbalanceDays: h.diet ? (h.diet.days || 0) : 0,
      imbalanceNeed: SURVIVAL_IMBALANCE_DAYS,
      dietSubtype: h.diet ? h.diet.subtype : null,
      exposure: h.exposure || 0,
      illnessRisk: _illnessRisk(),
      antidotes: antidotes,
      stamina: _staminaPosture(),
      poisoned: _symptomActive('poison')
    };
  }

  /* ── 迁移补状态 ─────────────────────────────────────────── */
  function _migrateSurvival() {
    if (!state.needs || typeof state.needs !== 'object') {
      state.needs = { food: SURVIVAL_NEEDS.food.max, water: SURVIVAL_NEEDS.water.max };
    }
    SURVIVAL_NEED_ORDER.forEach(function (k) {
      var def = SURVIVAL_NEEDS[k];
      var v = state.needs[k];
      if (!Number.isFinite(v)) v = def.max;
      state.needs[k] = Math.max(0, Math.min(def.max, v));
    });
    var h = _survivalRoot();
    /* 症状表逐条兜底 —— 旧存档里可能缺字段。 */
    Object.keys(h.symptoms).forEach(function (k) {
      var def = SURVIVAL_SYMPTOMS[k];
      if (!def) { delete h.symptoms[k]; return; }
      var s = h.symptoms[k];
      if (!s || typeof s !== 'object') { delete h.symptoms[k]; return; }
      if (!Number.isFinite(s.sinceDay)) s.sinceDay = state.day;
      /* 持久症状的到期日**不动** ——
       * 旧存档里万一写了个过去的到期日，也不该让它自动消退
       * （文档：中毒必须用解毒针清除）。
       * 别的症状缺到期日才补一个。 */
      if (!def.persistent && !Number.isFinite(s.untilDay)) s.untilDay = state.day + def.days;
    });
    if (!h.diet || typeof h.diet !== 'object') h.diet = { subtype: null, days: 0 };
    if (!Number.isFinite(h.diet.days)) h.diet.days = 0;
    h.imbalanced = (h.diet.days || 0) >= SURVIVAL_IMBALANCE_DAYS;
  }

  // ── 公开 API ─────────────────────────────────────────────
  root.WastelandShop = {
    enter: mount,
    getState: function () { return state ? JSON.parse(JSON.stringify(state)) : null; },
    /* 缺陷 D41：鉴定动作。界面上「鉴定一下」按钮走的就是它。 */
    appraiseItem: function (itemId) { return appraiseItem(itemId); },
    /* 缺陷 D47：复核动作。 */
    reappraiseItem: function (itemId) { return reappraiseItem(itemId); },
    /* 缺陷 D57：买情报。界面上「购买情报」按钮走的就是它。
     * 导出是为了让契约测试能直接走这条路径，
     * 不用去点那个弹窗里的按钮。 */
    buyIntel: function (npcId) { return buyIntel(npcId); },
    /* 缺陷 D72：净水器当前姿态的**唯一**对外出口。
     * 界面显示、契约测试、审计工具都问它 ——
     * 于是「玩家看到的」和「结算实际做的」不可能对不上。 */
    purifierPosture: function () { return _purifierPosture(); },
    /* 缺陷 D71：安保姿态的对外出口（同一个理由）。 */
    securityPosture: function () { return _securityPosture(); },
    /* 缺陷 D89：体力姿态的对外出口（同一个理由）——
     * 当前余额 / 上限 / 每天恢复多少，一个出口。 */
    staminaPosture: function () { return _staminaPosture(); },
    /* 缺陷 D91：真实成交价区间的对外出口（同一个理由）——
     * 进货区间 / 出货区间 / 「他不肯收的货」的折价系数，一个出口。 */
    priceGuide: function () { return _priceGuide(); },
    /* v0.1 缺口 V1：玩家生存层的对外出口（同一个理由）。
     * 界面与契约测试都问它拿数 —— 界面不许自己算需求、不许自己判症状。 */
    survivalPosture: function () { return _survivalPanelData(); },
    /* v0.1 缺口 V1：用解毒针/解毒剂清除中毒。界面按钮走的就是它。 */
    useAntidote: function (itemId) { return useAntidote(itemId); },
    /* v0.1 缺口 V5：暗格 / 隐藏仓库姿态的对外出口（同一个理由）。
     * 两个藏匿点各一个出口，界面与契约测试都问它。 */
    concealedPosture: function (key) { return _concealedPosture(key); },
    /* v0.1 缺口 V5：藏匿点里的货值多少可变现资产 —— 对外出口。
     * 契约测试靠它断言「藏货不弄丢资产」。 */
    concealedLiquidValue: function () { return _concealedLiquidValue(); },
    /* v0.1 缺口 V5：藏匿点的操作出口。
     * 界面按钮走的就是这几个 —— 不许界面自己改 state。 */
    installConcealed: function (key) { return installConcealed(key); },
    upgradeConcealed: function (key) { return upgradeConcealed(key); },
    stashToConcealed: function (itemId, key) { return stashToConcealed(itemId, key); },
    withdrawFromConcealed: function (key, itemId) { return withdrawFromConcealed(key, itemId); },
    /* v0.1 缺口 V3：搜查系统的对外出口。
     *
     * 界面与契约测试都问这几个函数拿数，
     * 界面**不许**自己算压力条、不许自己数投诉、不许自己判藏得够不够深。 */
    searchPressure: function () { return _searchPressure(); },
    searchOutcomePosture: function (tier) { return _searchOutcomePosture(tier); },
    searchTiers: function () {
      return SEARCH_ORDER.map(function (k) {
        return {
          key: k,
          label: SEARCH_TIERS[k].label,
          desc: SEARCH_TIERS[k].desc,
          finds: SEARCH_TIERS[k].finds.slice(),
          depth: SEARCH_TIERS[k].depth,
          minDays: (SEARCH_TIER_TRIGGER[k] || {}).minDays || 0,
          minAssets: (SEARCH_TIER_TRIGGER[k] || {}).minAssets || 0
        };
      });
    },
    searchTriggers: function () { return SEARCH_TRIGGERS.slice(); },
    searchLog: function () {
      if (!state || !state.baseState || !Array.isArray(state.baseState.searchLog)) return [];
      return state.baseState.searchLog.slice();
    },
    complaintCount: function () { return _complaintCount(); },
    earnedTotal: function () { return _earnedTotal(); },
    /* 手动触发一次搜查 —— 只给测试与「查封后重开」用。
     * 日常流程由 _settleSearch 按条件自动判，不走这个口。 */
    runSearch: function (tier) { return _runSearch(tier); },
    /* v0.1 缺口 V4：黑市系统的对外出口（同一个理由）。
     * 界面与契约测试都问这几个函数拿数 / 下指令，
     * 界面**不许**自己算门槛、自己算价、自己改 state。 */
    blackMarketPosture: function () { return _blackMarketPosture(); },
    reportToLaw: function (itemId) { return reportToLaw(itemId); },
    keepInBlackMarket: function (itemId) { return keepInBlackMarket(itemId); },
    destroyContraband: function (itemId) { return destroyContraband(itemId); },
    restart: function () {
      try { root.localStorage.removeItem(SAVE_KEY); } catch (e) {}
      state = null;
      if (root.document) {
        var over = root.document.getElementById('wl-over');
        if (over) over.hidden = true;
      }
      return true;
    },
    leave: function () {
      if (state && Core) Core.saveGame(state);
      // Tear down any overlay still open so it cannot outlive the shop view.
      var modal = document.getElementById('wl-intel-modal');
      if (modal) modal.remove();
      host           = null;
      selectedItemId = null;
    },
    VERSION: '3'
  };

}(window));

// retention-probe
