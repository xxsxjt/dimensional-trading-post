/* 界门交易行 · NPC与跨界商旅系统 · v1 */
(function(root){
  'use strict';

  // ── 工具 ──────────────────────────────────────────────────────────────────
  function pick(arr){return arr[Math.floor(Math.random()*arr.length)];}
  function pickN(arr,n){
    var a=arr.slice(),r=[];
    while(r.length<n&&a.length){var i=Math.floor(Math.random()*a.length);r.push(a.splice(i,1)[0]);}
    return r;
  }
  function rand(min,max){return min+Math.random()*(max-min);}
  function clamp(v,lo,hi){return v<lo?lo:v>hi?hi:v;}

  // ── 标签池 ────────────────────────────────────────────────────────────────
  var IDENTITY_TAGS=[
    '拾荒者','工地采购','黑市商人','执法人员','医疗工作者',
    '工程师/技术人员','农场主','酿酒师','势力代表','情报贩子','可接受派遣'
  ];
  var FACTION_TAGS=['执法派','黑市派','中立','势力派系'];
  var PERSONALITY_TAGS=[
    '记仇','软弱','守法','地头蛇','健谈','多疑','冲动','谨慎','嗜酒','清醒主义者','仗义'
  ];
  // 鉴定专家标签的分类名必须与 ITEM_CATALOG 的 category 完全一致。
  // 目录用英文键（material / chemical / food …），标签池若写中文，
  // evaluateTrade 拼出来的 '鉴定专家:' + item.category 永远匹配不上，
  // 整条「工具鉴定」分支就是死的。
  var ABILITY_TAGS=[
    '鉴定专家:material','鉴定专家:chemical','鉴定专家:food',
    '容易被骗',
    '擅长城区搜索','擅长野外搜索','擅长工业区搜索',
    '高体力','武装','搜索:电子','搜索:医疗','搜索:食物','搜索:机械',
    '可靠','不可靠'
  ];
  var SHOPPING_TAGS=[
    '批发买家','批发卖家','急于出手','急于购买',
    '只买套装','指定规格','分期付款'
  ];
  // 世界表。顺序绝对不能重排——旧存档里的访客世界是用下标存的
  // （LEGACY_VISITOR_WORLD_ORDER），挪一下位置就会把老档的商旅送到错的世界。
  // status: 'playable' = 已实现完整内容；'wip' = 规划中，菜单里标注「开发中」。
  var WORLD_ORDER=[
    {id:'wasteland_nuclear',name:'核爆废土',mark:'☢',color:'#ffc867',status:'playable'},
    {id:'wasteland_plague',name:'瘟疫荒原',mark:'✚',color:'#85edbc',status:'wip'},
    {id:'wasteland_ai',name:'机械末日',mark:'⚙',color:'#ff7e8e',status:'wip'},
    {id:'xianxia_sect',name:'灵霄宗门界',mark:'☯',color:'#bb9bff',status:'playable'},
    {id:'xianxia_mortal',name:'凡界集市',mark:'▦',color:'#a7b8ce',status:'wip'},
    {id:'steampunk',name:'蒸汽帝国',mark:'⚙',color:'#79e7ee',status:'wip'},
    {id:'cybermage',name:'赛博魔法城',mark:'⌘',color:'#bb9bff',status:'wip'},
    {id:'medieval',name:'中世纪王国',mark:'⚗',color:'#85edbc',status:'wip'},
    {id:'stellar',name:'星际外站',mark:'✦',color:'#79e7ee',status:'wip'},
    {id:'ancient_empire',name:'古代帝国集市',mark:'◇',color:'#ffc867',status:'wip'},
    {id:'unknown',name:'第十一界 · 未知',mark:'?',color:'#a7b8ce',status:'wip'}
  ];
  var LEGACY_VISITOR_WORLD_ORDER=[WORLD_ORDER[0],WORLD_ORDER[5],WORLD_ORDER[1],WORLD_ORDER[6],WORLD_ORDER[9],WORLD_ORDER[4]];
  // 商旅角色 → 出身世界。只有两个世界是完整实现的，其余角色都属于这两界中的一个；
  // informant（情报贩子）不属于任何一界，他从维度中转站来，所以在下面退回默认值。
  var VISITOR_WORLDS={
    scavenger:WORLD_ORDER[0],
    trader:WORLD_ORDER[0],
    medic:WORLD_ORDER[0],
    contractor:WORLD_ORDER[0],
    herbalist:WORLD_ORDER[3],
    alchemist:WORLD_ORDER[3],
    cultivator:WORLD_ORDER[3],
    collector:WORLD_ORDER[3]
  };
  var WORLD_BY_ID={};
  WORLD_ORDER.forEach(function(w){WORLD_BY_ID[w.id]=w;});
  // 已实现完整内容的世界——玩家只能在这两个里选，其余标注开发中
  var PLAYABLE_WORLDS=WORLD_ORDER.filter(function(w){return w.status==='playable';});
  function worldById(id){return WORLD_BY_ID[id]||null;}

  // 互斥规则（11.3节）
  var MUTEX=[
    ['嗜酒','清醒主义者'],
    ['鉴定专家:material','容易被骗'],
    ['鉴定专家:chemical','容易被骗'],
    ['鉴定专家:food','容易被骗'],
    ['记仇','软弱'],
    ['冲动','谨慎'],
    ['可靠','不可靠']
  ];

  function hasConflict(tags,candidate){
    for(var i=0;i<MUTEX.length;i++){
      var pair=MUTEX[i];
      if(pair.indexOf(candidate)!==-1){
        var other=pair[pair[0]===candidate?1:0];
        if(tags.indexOf(other)!==-1)return true;
      }
    }
    return false;
  }

  function addUnique(tags,pool,count){
    var shuffled=pool.slice().sort(function(){return Math.random()-0.5;});
    for(var i=0;i<shuffled.length&&tags.length<tags.length+count;i++){
      if(!hasConflict(tags,shuffled[i])&&tags.indexOf(shuffled[i])===-1){
        tags.push(shuffled[i]);
        if(--count<=0)break;
      }
    }
    return tags;
  }

  // ── 随机姓名生成 ──────────────────────────────────────────────────────────
  var SURNAMES=['陈','王','李','张','刘','赵','周','吴','郑','孙','钟','林'];
  var GIVEN=['铁','锋','义','柱','仓','漠','砂','荒','沛','烛','砾','尘','卯','壬'];
  function randomName(){
    return pick(SURNAMES)+pick(GIVEN)+(Math.random()<0.5?pick(GIVEN):'');
  }

  function worldForNpc(npc){
    var known=VISITOR_WORLDS[npc&&npc.role]||{id:'',name:'维度中转站',mark:'◇',color:'#79e7ee'};
    var rawWorldId=npc&&npc.worldId;
    var legacyId=typeof rawWorldId==='number'?rawWorldId:typeof rawWorldId==='string'&&/^\d+$/.test(rawWorldId)?Number(rawWorldId):0;
    var legacy=legacyId>0&&legacyId%1===0
      ? LEGACY_VISITOR_WORLD_ORDER[legacyId-1]||WORLD_ORDER[legacyId-1]
      : null;
    return {
      id:legacy&&legacy.id||typeof rawWorldId==='string'&&!/^\d+$/.test(rawWorldId)&&rawWorldId||known.id,
      name:npc&&npc.worldName||legacy&&legacy.name||known.name,
      mark:npc&&npc.worldMark||legacy&&legacy.mark||known.mark,
      color:npc&&npc.worldColor||legacy&&legacy.color||known.color
    };
  }

  // ── 1. generateNPC(role) ──────────────────────────────────────────────────
  // role: 'customer' | 'dispatcher' | 'bidder'
  function generateNPC(role){
    var tags=[];

    // 身份：1-2个
    addUnique(tags,IDENTITY_TAGS,1+Math.floor(Math.random()*2));

    // 派遣员强制含"可接受派遣"
    if(role==='dispatcher'&&tags.indexOf('可接受派遣')===-1){
      tags.push('可接受派遣');
    }

    // 阵营：1个
    var faction=pick(FACTION_TAGS);
    tags.push(faction);

    // 性格：1-3个，互斥过滤
    addUnique(tags,PERSONALITY_TAGS,1+Math.floor(Math.random()*3));

    // 能力：1-2个，互斥过滤
    addUnique(tags,ABILITY_TAGS,1+Math.floor(Math.random()*2));

    // 购物：0-2个
    addUnique(tags,SHOPPING_TAGS,Math.floor(Math.random()*3));

    return {
      id:'npc_'+(Date.now()%1e9)+'_'+Math.floor(Math.random()*1e4),
      name:randomName(),
      faction:faction,
      tags:tags,
      funds:Math.floor(rand(50,2000)),
      relation:0,           // 关系值 -100..100
      events:[],            // 最近3-5条关键事件
      role:role||'customer'
    };
  }

  // ── 1b. 柜台商旅的标签 ───────────────────────────────────────────────────
  // generateNPC 面向拍卖竞拍人，是随机的；柜台商旅的身份是配置里写死的
  // （工地采购就是工地采购，不该随机成「拾荒者」）。所以这里按角色映射
  // 出一套与角色一致的标签，而不是复用 generateNPC 的随机池。
  //
  // 之前柜台商旅完全没有 tags，evaluateTrade 的「工具判定」分支整条是死的。
  var ROLE_IDENTITY_TAG={
    scavenger: '拾荒者',
    trader:    '批发卖家',
    medic:     '医疗工作者',
    contractor:'工地采购',
    herbalist: '农场主',
    alchemist: '工程师/技术人员',
    cultivator:'势力代表',
    collector: '批发买家',
    informant: '情报贩子'
  };
  // 角色 → 阵营。
  //
  // 这里的名字必须与下面 createReputation() 里的 FACTIONS **逐字相同**。
  // 之前这里是 '中立'，而 reputation.factions 的键是
  // ['执法派','黑市派','拾荒者群体','势力派系'] —— 没有 '中立' 这一项。
  // 于是 confirmCounterSale 里的 `reputation.factions[npc.faction] !== undefined`
  // 判假，整段分阵营写入被跳过：
  //   **分阵营声望永远是 0**，四个键全是死的。
  // 探针实测：103 个每日商旅里 63 个 faction='中立'，
  // 成交 1 次后四个阵营的声望全部纹丝不动。
  //
  // 现在用一张显式的对照表把角色映射到真实存在的阵营，
  // 并且让每个阵营都有角色能落到（不然另一个方向又是死键）。
  //
  // 拾荒者是废土的主力，工地采购吃执法派的采购票，
  // 情报贩子跟黑市派穿一条裤子，修士属于势力派系。
  var ROLE_FACTION_TAG={
    scavenger: '拾荒者群体',
    trader:    '执法派',
    medic:     '中立',
    contractor:'执法派',
    herbalist: '中立',
    alchemist: '中立',
    cultivator:'势力派系',
    collector: '执法派',
    informant: '黑市派'
  };
  // 角色不在表里时的兜底阵营。
  var DEFAULT_FACTION='中立';
  // createReputation() 的阵营清单——「中立」也是一档，
  // 不然角色映射表里指向 '中立' 的几个角色又会变成死写入。
  var FACTIONS=['执法派','黑市派','拾荒者群体','势力派系','中立'];
  // 哪些角色属于哪个阵营 —— 供 UI 展示与静态审计双向核对。
  var FACTION_ROLES={
    '执法派':['trader','contractor','collector'],
    '黑市派':['informant'],
    '拾荒者群体':['scavenger'],
    '势力派系':['cultivator'],
    '中立':['medic','herbalist','alchemist']
  };
  // 把任意角色归到 reputation.factions 里真实存在的键。
  // 拿不到就退到 '中立'，而不是退到一个不存在的键。
  function factionOfRole(role){
    var f=ROLE_FACTION_TAG[role];
    if(f&&FACTIONS.indexOf(f)!==-1)return f;
    return DEFAULT_FACTION;
  }
  // 每个角色最可能带哪种鉴定工具——必须用目录里的英文 category
  var ROLE_EXPERT_CATEGORY={
    scavenger: 'material',
    trader:    'food',
    medic:     'food',
    contractor:'material',
    herbalist: 'food',
    alchemist: 'chemical',
    cultivator:'food',
    collector: 'food',
    informant: null
  };
  // 非鉴定类能力标签（挑掉鉴定专家:*，专家标签单独按角色发）
  var PLAIN_ABILITY_TAGS=ABILITY_TAGS.filter(function(t){return t.indexOf('鉴定专家:')!==0;});

  function buildDailyTags(role){
    var tags=[];
    var identity=ROLE_IDENTITY_TAG[role];
    if(identity) tags.push(identity);
    // 阵营必须来自 factionOfRole()：它保证结果一定是 reputation.factions
    // 里真实存在的键。直接取 ROLE_FACTION_TAG[role] 会在角色表变动时
    // 又一次写出不存在的键，把分阵营声望静默打死。
    var faction=factionOfRole(role);
    tags.push(faction);

    // 性格：0-2个（互斥由 addUnique 处理）
    addUnique(tags,PERSONALITY_TAGS,Math.floor(Math.random()*3));

    // 能力：鉴定专家标签按角色倾向发放，其余能力随机 0-1 个
    var expertCat=ROLE_EXPERT_CATEGORY[role];
    if(expertCat&&Math.random()<0.6) tags.push('鉴定专家:'+expertCat);
    addUnique(tags,PLAIN_ABILITY_TAGS,Math.random()<0.4?1:0);

    // 购物倾向：0-2个
    addUnique(tags,SHOPPING_TAGS,Math.floor(Math.random()*3));
    return {tags:tags,faction:faction};
  }

  // ── 2. evaluateTrade(npc, item, playerSkill) ─────────────────────────────
  // item: {category, subtype, genuine, quality}
  // playerSkill: 0-1 （0=无据，1=满级）
  // 返回 {confidence, verdict, method}
  //   method: 'tool' | 'skill' | 'guess'
  //   verdict: 'authentic' | 'fake' | 'uncertain'
  //   confidence: 0-1
  function evaluateTrade(npc,item,playerSkill){
    var tags=npc.tags||[];
    var itemType=(item&&(item.category||item.type))||'unknown';

    // 工具检测：npc携带对应鉴定专家标签即视为有工具
    var expertTag='鉴定专家:'+itemType;
    var hasTool=tags.indexOf(expertTag)!==-1;

    if(hasTool){
      return {
        confidence:1,
        verdict:item.genuine===false?'fake':'authentic',
        method:'tool'
      };
    }

    // 容易被骗：极低skill
    if(tags.indexOf('容易被骗')!==-1){
      playerSkill=Math.max(0,playerSkill-0.4);
    }

    // 多疑：提升npc自身的警觉，但这里评估的是NPC对物品的判断
    // playerSkill代表玩家的鉴定技能水平
    var skill=clamp(playerSkill||0,0,1);

    if(skill<0.1){
      // 完全无据：纯随机
      var guess=Math.random()<0.5;
      return {
        confidence:0.5,
        verdict:guess?'authentic':'fake',
        method:'guess'
      };
    }

    // 技能估算：越高越准
    var noise=(1-skill)*0.6;
    var trueConf=item.genuine===false?0.2-skill*0.15:0.8+skill*0.15;
    var conf=clamp(trueConf+(Math.random()-0.5)*noise,0.05,0.95);
    var verdict=conf>0.5?'authentic':'fake';
    if(Math.abs(conf-0.5)<0.15)verdict='uncertain';

    return{confidence:conf,verdict:verdict,method:'skill'};
  }

  // ── 3. negotiatePrice(npc, item, basePrice) ──────────────────────────────
  // 返回NPC出价（number）
  // 注意：目录早就从单层 type 字段改成了 category / subtype 两级英文键，
  // 这里如果还按 item.type === '酒' 判定，分支永远走不到。
  // 一律按 category 判定，必要时再看 subtype。
  function _isAlcohol(item){
    return !!(item&&item.category==='alcohol');
  }
  function _isMedicine(item){
    return !!(item&&item.category==='medicine');
  }
  /* 缺陷 D63：违禁品判定。
   *
   * 现在 item.contraband **真的**存在了 ——
   * 以前 createItem 从不把目录里的 `contraband:true` 拷到实例上，
   * 所以下面第一条判据恒为 undefined，是条死路。
   * 真正干活的是后两条（category / tags）。
   *
   * 现在第一条活了，判据从「碰巧对」变成「本来就对」。
   * 界面侧（ui.js 的 isContraband）用的是同一套判据，
   * 两边判得不一样的话，玩家会撞上「看不出是违禁品却被拒收」。 */
  function _isContraband(item){
    if(!item)return false;
    /* 缺陷 D66：判据只有一份 —— Core.isContraband。
     *
     * 以前这里自己抄了一份三判据（标志 / 品类 / 标签），
     * core、shop、npc 各写各的，拍卖箱子的那份（D65）还更窄。
     * 抄出来的判据宽度不一样，于是「柜台拒收、拍卖照收」。
     *
     * Core 不在的时候（单独加载 npc.js 的场景）退回本地判据，
     * 保证这个模块永远能独立工作。 */
    var Core = root.WastelandCore;
    if(Core && typeof Core.isContraband === 'function') return Core.isContraband(item);
    if(item.contraband===true)return true;
    if(item.category==='illegal')return true;
    var tags=item.tags||[];
    return tags.indexOf('illegal')!==-1;
  }
  /* 缺陷 D65：拍卖语境下「这箱里装的是什么」。
   *
   * 以前拍卖传给 negotiatePrice 的 item 只有 { basePrice, auctionBid:true } ——
   * 没有 category、没有 tags、没有 contraband。
   * 于是下面这两行：
   *     if(tags.indexOf('黑市商人')!==-1&&_isContraband(item))bid*=rand(1.2,1.5);
   *     if(tags.indexOf('执法人员')!==-1&&_isContraband(item))return 0;
   * 里的 _isContraband(item) **恒为 false** —— 它们是**死分支**。
   *
   * 后果：拍卖奖池里明明有炸药块、伪造证件、手枪（high 档 5 件里 3 件是违禁品），
   * 但竞拍者对「箱里是什么」**毫无概念**：
   *   · 执法人员照样举牌拍违禁品 —— 该拒的没拒
   *   · 黑市商人对违禁品不抬价 —— 该抬的没抬
   *
   * 更荒唐的是：线索系统（D45）已经把「这一箱里有违禁品」告诉玩家了，
   * 玩家看得见箱底清单写着「拆过封条的无票据」，
   * NPC 却连箱里有没有违禁品都不知道。
   *
   * 现在拍卖把**箱内的东西**一起传进来：crate 字段（品类数组 + 是否含违禁品）。
   * 于是：
   *   · 箱里有违禁品 → 执法人员**拒拍**（这一轮不出手）
   *   · 箱里有违禁品 → 黑市商人**抬价**（违禁品是他的生意）
   *   · 箱里有酒      → 嗜酒 / 清醒主义者的老规矩也终于生效
   *   · 箱里有药品    → 医疗工作者的老规矩也终于生效
   *
   * 判据跟柜台侧共用同一套 _isContraband / _isAlcohol / _isMedicine，
   * 不另立一套 —— 两边判得不一样就会出现「柜台拒收、拍卖照收」。
   */
  /* 缺陷 D66：箱子的违禁判据。
   *
   * 现在 crate.contraband 是用 Core.isContraband 算出来的 ——
   * 与柜台侧、界面侧**同一套**判据。
   * 所以这里不需要自己再判一次，只需要把箱子自带的结论读出来，
   * 外加一条兜底：categories 里有 illegal 品类也算。
   *
   * 【知识契约】NPC 知道的必须是玩家看得见的：
   *   玩家现在能从箱底清单上看到「箱底夹层：开锁工具套装（无票据）」，
   *   所以 NPC 知道 low 档箱里有违禁品是**合理的** ——
   *   以前玩家看不见、NPC 也不知道，两边一致但都错；
   *   现在玩家看得见、NPC 也知道，两边一致且都对。 */
  function _crateHasContraband(crate){
    if(!crate)return false;
    if(crate.contraband===true)return true;
    /* 兜底：categories 里有 illegal 品类（清单上写着违禁品品类）。
     * 即使 contraband 标志丢了，也仍然拒拍 —— 那是玩家看得见的信息。 */
    if(Array.isArray(crate.categories)&&crate.categories.indexOf('illegal')!==-1)return true;
    return false;
  }
  function _crateHasCategory(crate,cat){
    if(!crate)return false;
    if(Array.isArray(crate.categories)&&crate.categories.indexOf(cat)!==-1)return true;
    return false;
  }
  function negotiatePrice(npc,item,basePrice){
    var tags=npc.tags||[];
    var price=basePrice;

    // 拍卖语境：竞拍者要的是「愿意出多高」，跟柜台议价的「愿意出多低」相反。
    //
    // 以前这里完全没看拍卖标记，拍卖传进来的描述对象里的标记被丢掉，
    // 于是拍卖沿用了柜台那一套**压价**系数：
    //   谨慎 ×0.6~0.85、拾荒者 ×0.5~0.8、批发买家 ×0.7~0.85
    // 结果竞拍者的「意愿价」永远**低于起拍价**，
    // 条件 `aiMax > auc.currentBid` 永远不成立 —— NPC 一次都举不了牌。
    // 实测 high 档（起拍 ¤500）两位竞拍者的意愿价只有 ¤293 / ¤419，
    // 30 局里有 21 局没有任何 NPC 出过价。
    //
    // 现在拍卖走独立的一套：竞价有竞争性，意愿价要高于起拍价，
    // 但仍然受资金上限和「拒绝类标签」约束。
    //
    // 标记用专门的 `auctionBid` 字段，而不是复用 `type`：
    // `type` 在这个项目里是「物品类别」的意思（对应目录的 category/subtype），
    // 借用它来表达「这是竞价语境」会让静态审计把这条分支误判成不可达
    // （目录里确实没有 type === 'auction' 的物品，因为拍卖传的本来就不是物品）。
    if(item&&item.auctionBid){
      var bid=basePrice;
      /* 缺陷 D65：箱内的东西现在**看得见**了。
       *
       * 以前这里判的是 _isAlcohol(item) / _isContraband(item)，
       * 而拍卖传进来的 item 只有 { basePrice, auctionBid:true } ——
       * 所以这两条判据恒为 false，
       * 「嗜酒」「黑市商人」「清醒主义者」「执法人员」「医疗工作者」
       * 在拍卖上的规矩全是**死分支**。
       *
       * 现在先算出「这箱里有什么」，再据此判。
       * crate 就是拍卖状态里新加的箱子内容描述。 */
      var crate=item.crate||null;
      var crateAlcohol = _crateHasCategory(crate,'alcohol');
      var crateContraband = _crateHasContraband(crate);
      var crateMedicine = _crateHasCategory(crate,'medicine');
      /* 旧存档没有 crate 字段 —— 那就退回原来的判据（对空 item 仍然是 false），
       * 行为与修复前一致，不会因为存档升级而突然换一批竞拍者。 */
      var seesAlcohol = crate ? crateAlcohol : _isAlcohol(item);
      var seesContraband = crate ? crateContraband : _isContraband(item);
      var seesMedicine = crate ? crateMedicine : _isMedicine(item);
      if(tags.indexOf('急于购买')!==-1)bid*=rand(1.15,1.45);
      if(tags.indexOf('冲动')!==-1)bid*=rand(1.05,1.35);
      if(tags.indexOf('嗜酒')!==-1&&seesAlcohol)bid*=rand(1.2,1.6);
      if(tags.indexOf('黑市商人')!==-1&&seesContraband)bid*=rand(1.2,1.5);
      if(tags.indexOf('医疗工作者')!==-1&&seesMedicine)bid*=rand(1.05,1.25);
      // 清醒主义者对酒拒绝；执法人员拒绝违禁品
      if(tags.indexOf('清醒主义者')!==-1&&seesAlcohol)return 0;
      /* 缺陷 D65：执法人员拒拍违禁品 —— 这一条以前**从来没生效过**。
       *
       * 现在真的生效了：箱里有违禁品，执法人员这一轮**不出手**。
       * 后果是玩家能观察到「这一轮对面没人跟价」，
       * 而箱底清单上写着「拆过封条的无票据」——
       * 玩家知道为什么没人跟。 */
      if(tags.indexOf('执法人员')!==-1&&seesContraband)return 0;
      // 谨慎与拾荒者在拍卖上也会举牌，只是抬得少
      if(tags.indexOf('谨慎')!==-1)bid*=rand(0.95,1.1);
      if(tags.indexOf('拾荒者')!==-1)bid*=rand(0.9,1.05);
      if(tags.indexOf('批发买家')!==-1)bid*=rand(0.95,1.1);
      // 至少要比起拍价高一点，否则还是举不了牌
      if(bid<=basePrice)bid=basePrice*rand(1.02,1.12);
      if (typeof npc.funds === 'number' && isFinite(npc.funds)) {
        bid = Math.min(bid, npc.funds);
      }
      if (!isFinite(bid) || bid < 0) bid = 0;
      return Math.floor(bid);
    }

    // 急于购买：接受高价
    if(tags.indexOf('急于购买')!==-1)price*=rand(1.0,1.3);
    // 谨慎：压价
    if(tags.indexOf('谨慎')!==-1)price*=rand(0.6,0.85);
    // 冲动：可能溢价
    if(tags.indexOf('冲动')!==-1)price*=rand(0.9,1.4);
    // 批发买家：压低单价
    if(tags.indexOf('批发买家')!==-1)price*=rand(0.7,0.85);
    // 拾荒者：低预算抵触高价
    if(tags.indexOf('拾荒者')!==-1)price*=rand(0.5,0.8);
    // 嗜酒且物品是酒：溢价
    if(tags.indexOf('嗜酒')!==-1&&_isAlcohol(item))price*=rand(1.1,1.5);
    // 清醒主义者对酒拒绝
    if(tags.indexOf('清醒主义者')!==-1&&_isAlcohol(item))return 0;
    // 医疗工作者对药品加价
    if(tags.indexOf('医疗工作者')!==-1&&_isMedicine(item))price*=rand(1.0,1.2);
    // 黑市商人对违禁品兴趣
    if(tags.indexOf('黑市商人')!==-1&&_isContraband(item))price*=rand(1.1,1.4);
    // 执法人员拒绝违禁品
    if(tags.indexOf('执法人员')!==-1&&_isContraband(item))return 0;
    // 资金上限约束。
    // NPC 没有 funds 字段时（柜台商旅就没有 —— 它不是 generateNPC 造出来的），
    // Math.min(price, undefined) 得到 NaN，整个报价直接废掉。
    // 所以这里只在 funds 是有限数字时才当作上限用。
    if (typeof npc.funds === 'number' && isFinite(npc.funds)) {
      price = Math.min(price, npc.funds);
    }
    if (!isFinite(price) || price < 0) price = 0;
    return Math.floor(price);
  }

  // ── 4. resolveOutcome(npc, item, verdict) ────────────────────────────────
  // verdict: 'authentic'|'fake'|'uncertain'
  // 返回后果类型字符串
  // face/note/silent/spread/report/nothing
  function resolveOutcome(npc,item,verdict){
    if(verdict==='authentic')return'nothing';

    var tags=npc.tags||[];

    /* 缺陷 D58：「仗义」以前是个纯装饰标签。
     *
     * 它的字面意思很清楚：这个人重情义，不会把事情做绝。
     * 但它从来没有被任何一处代码读过 ——
     * 于是「仗义」和「记仇」「多疑」一样，只是标签池里一个词。
     *
     * 现在给它一个**可观测的后果**：他看穿了假货，但他不闹。
     *   · 不当场翻脸（face）—— 交易照常完成；
     *   · 不记仇、不追责 —— 声望一分不扣。
     *
     * 效果是「仗义」的人给了一条**没有代价的出路**：
     * 卖给他仿品不会被当场识破掉（不翻脸），也不会被事后追责。
     * 这不是白送 —— 假货按仿品价出账（缺陷 D52 的按件折价照旧生效），
     * 玩家拿到的本来就比真货少。 */
    if(tags.indexOf('仗义')!==-1)return'forgive';

    // 当场发现（工具鉴定或多疑型高概率）
    var immediateChance=tags.indexOf('多疑')!==-1?0.6:0.3;
    if(Math.random()<immediateChance)return'face';

    // 延迟反馈
    if(tags.indexOf('记仇')!==-1){
      // 记仇：高影响力→举报或散布
      if(tags.indexOf('地头蛇')!==-1)return Math.random()<0.5?'report':'spread';
      if(tags.indexOf('守法')!==-1)return'report';
      return Math.random()<0.4?'spread':'note';
    }
    if(tags.indexOf('软弱')!==-1)return'nothing';
    if(tags.indexOf('守法')!==-1)return Math.random()<0.6?'report':'note';
    if(tags.indexOf('地头蛇')!==-1||tags.indexOf('健谈')!==-1)return'spread';
    // 默认：随机
    return pick(['note','silent','spread','nothing']);
  }

  // ── 4b. 标签效果表（缺陷 D58）─────────────────────────────────────
  //
  // 缺陷 D58：标签池里有 43+ 个标签，但**只有一部分**被游戏规则读过。
  // 探针实测（2026-11-29）：23 个标签写进了 npc.tags，
  // 却**没有任何一处代码读它们** —— 它们耗掉了随机数、
  // 占着 UI 上的位置，却对玩法零影响。
  //
  // 更糟的是 negotiatePrice 里那套标签定价逻辑（急于购买/谨慎/冲动/
  // 批发买家/拾荒者/嗜酒/清醒主义者/医疗工作者/黑市商人/执法人员）
  // 在**柜台路径上根本没被调用** —— 柜台出价走的是
  // evaluateCounterOffer 里另一条独立公式。
  // 于是「他今天急着买」这件事，玩家永远看不出来。
  //
  // 修法：**每个标签都必须落到一个可观测的后果上**。
  // 这张表就是那张契约的单一真值源 ——
  //   · counter   柜台议价时乘在出价上的系数（确定性，不抽随机数）
  //   · dispatch  派遣时的体力折扣 / 空手率修正 / 战利品偏好
  //   · outcome   鉴定后果上的特殊处理
  //
  // 【PRNG 契约】这里的所有系数都必须是**确定性的**。
  // 多抽一次 Math.random() 就把整条种子随机流往后推，
  // 依赖固定种子的测试（auction-rules / economy-contract）会飘。
  var TAG_EFFECTS = {
    /* ── 性格 ───────────────────────────────────────────── */
    // 仗义：他不会把事情闹大。仿品被他看穿时，他默默放走，不翻脸、不追责。
    '仗义':       {outcome:'forgive'},
    /* ── 购物倾向 ───────────────────────────────────────── */
    // 批发买家：单价压得低，但一次要得多（凑整单时另给加成）。
    '批发买家':   {counter:-0.10},
    // 批发卖家：他手里的货按批发价走（柜台侧作用在访客报价上）。
    '批发卖家':   {counter:0.06, visitor:-0.04},
    // 急于出手：急着清仓 → 报价压低；作为买家则溢价。
    '急于出手':   {counter:0.05, visitor:-0.05},
    // 急于购买：等不及 → 溢价。
    '急于购买':   {counter:0.10},
    // 只买套装：只收整单。柜台上的货凑不齐整单，他只按折价收。
    '只买套装':   {counter:-0.12, requiresSet:true},
    // 指定规格：只收达到一定品质的货。
    '指定规格':   {counter:-0.06, qualityFloor:3},
    // 分期付款：先付一部分，剩下的记账，到期回收。
    '分期付款':   {counter:0.04, installment:true},
    /* ── 身份 ───────────────────────────────────────────── */
    // 工地采购：要工程料，不要药品与科技品（不碰清单之外的软需求）。
    '工地采购':   {counter:0.03, prefer:['material','equipment']},
    // 农场主：要食物与水。
    '农场主':     {counter:0.03, prefer:['food','water','medicine']},
    // 工程师/技术人员：要机械与电子。
    '工程师/技术人员': {counter:0.03, prefer:['equipment','tech','material']},
    // 酿酒师：要农产品与容器，出的价也更高。
    '酿酒师':     {counter:0.04, prefer:['food','material']},
    // 势力代表：单笔吃得下更多。
    '势力代表':   {counter:0.05},
    // 情报贩子：卖消息的，对实物不感兴趣。
    '情报贩子':   {counter:-0.04},
    /* ── 能力 ───────────────────────────────────────────── */
    // 高体力：派遣更省体力。
    '高体力':     {dispatchStamina:0.7},
    // 武装：空手率下降（带着家伙出门，不容易空手）。
    '武装':       {dispatchEmpty:-0.08},
    // 可靠：空手率进一步下降，货也更值钱。
    '可靠':       {dispatchEmpty:-0.04, dispatchQuality:1},
    // 不可靠：反过来。
    '不可靠':     {dispatchEmpty:+0.08, dispatchQuality:-1},
    // 擅长城区/野外/工业区搜索：对应的战利品品类更容易出现，品质略好。
    '擅长城区搜索': {lootCategory:'misc', lootCategory2:'equipment', dispatchQuality:1},
    '擅长野外搜索': {lootCategory:'food', lootCategory2:'material', dispatchQuality:1},
    '擅长工业区搜索': {lootCategory:'material', lootCategory2:'equipment', dispatchQuality:1},
    // 搜索:电子 / 医疗 / 食物 / 机械：战利品偏向对应品类。
    '搜索:电子':  {lootCategory:'tech'},
    '搜索:医疗':  {lootCategory:'medicine'},
    '搜索:食物':  {lootCategory:'food'},
    '搜索:机械':  {lootCategory:'equipment'}
  };

  /* 柜台标签效果：把 npc.tags 折成一个**确定性**的乘数与规则集。
   *
   * ctx: {items:[...], categories:{...}, qualityFloor:...}
   *
   * 【PRNG 契约】这里**绝对不许抽随机数**。
   * 原因见 D41 / D57：generateDailyNPCs 每天都要跑，
   * 多抽一次就把整条种子随机流往后推，
   * 依赖固定种子的测试会随机地多出一次夜间失窃、仓库腾出一格。
   *
   * 返回 {multiplier, requiresSet, qualityFloor, installment, prefer}。 */
  function counterTagBonus(npc, ctx) {
    var tags = (npc && npc.tags) || [];
    var c = ctx || {};
    var mult = 1.0;
    var requiresSet = false;
    var qualityFloor = 0;
    var installment = false;
    var prefer = null;
    /* 缺陷 D74：「只买套装」没凑齐整单时的折扣（1.0 = 没打折）。 */
    var setDiscount = 1.0;

    for (var i = 0; i < tags.length; i++) {
      var eff = TAG_EFFECTS[tags[i]];
      if (!eff) continue;
      if (typeof eff.counter === 'number') mult *= (1 + eff.counter);
      if (eff.requiresSet) requiresSet = true;
      if (typeof eff.qualityFloor === 'number' && eff.qualityFloor > qualityFloor) {
        qualityFloor = eff.qualityFloor;
      }
      if (eff.installment) installment = true;
      if (eff.prefer && !prefer) prefer = eff.prefer;
    }

    /* 「只买套装」：他只收**整单**。
     * 柜台上的货凑不齐他要的清单时，他只肯按折价收。
     * 这里的判定用 wantRatio（需求达成率）——
     * 那是 evaluateCounterOffer 已经算出来的量，语义正好是「凑齐了没有」。
     * 必须给一个**下限**：要求整单却只买得起零散几件时，
     * 出价不能塌到 0（那会让玩家摆一柜台货换不到一个子儿）。 */
    if (requiresSet) {
      var ratio = (typeof c.wantRatio === 'number' && isFinite(c.wantRatio)) ? c.wantRatio : 1.0;
      if (ratio < 1.0) {
        /* 没凑齐整单：他按「零散收购」打折。
         * 折扣随缺口加深，但下限是 0.72 —— 不至于让整笔交易归零。 */
        var miss = 1.0 - ratio;
        var setMult = Math.max(0.72, 1 - 0.28 * miss);
        mult *= setMult;
        /* 缺陷 D74：这一段折扣也要**报出去**。
         *
         * 不报的话，界面上逐条列出的标签乘数加起来
         * 跟实际出价对不上 —— 玩家按列出来的数算出来的价是错的。
         * 「清单达成率」那一条已经在界面上显示了，
         * 正好把这一条接上去。 */
        setDiscount = setMult;
      }
    }

    /* 「指定规格」：低于品质门槛的货他按次品收。
     *
     * 这里**不**把它折成一个总乘数 ——
     * 按件算才符合缺陷 D52 立下的原则：
     * 一件次品只压它自己那件，同柜的真货一分不少。
     * 所以这里只把门槛**报出去**，由柜台侧按件作用。 */

    if (!isFinite(mult) || mult <= 0) mult = 1.0;
    /* 缺陷 D74：把**每个标签各自贡献了多少**报出去。
     *
     * 以前只返回一个总的 multiplier ——
     * 玩家在柜台上看到的是「批发买家」「急于购买」这些词，
     * 却看不到它们各自把自己的出价抬/压了多少。
     * 于是「标签影响出价」这件事**只有一半是真的**：
     * 标签确实改了价，但玩家**看不见**改了多少，
     * 也就没法据此决策（该找谁卖、摆什么货）。
     *
     * 跟 D62（声誉系数）是同一族：D62 修了声誉那一半，
     * 标签这一半被落下了。
     *
     * 这里按标签列出：
     *   {tag:'批发买家', counter:-0.10}  → 乘数 ×0.90
     * 数字来自 TAG_EFFECTS 自己，不另抄一份。 */
    var breakdown = [];
    for (var j = 0; j < tags.length; j++) {
      var eff2 = TAG_EFFECTS[tags[j]];
      if (!eff2 || typeof eff2.counter !== 'number') continue;
      breakdown.push({tag: tags[j], counter: eff2.counter});
    }
    /* 缺陷 D74：没凑齐整单的零散收购折扣也报出去。
     *
     * 它不是某个标签的「固有属性」——
     * 同一个标签，凑齐整单时不打折，没凑齐时打折。
     * 所以它单独一条。
     *
     * 口径统一：**每一行的 counter 都是偏移量**，乘数 = 1 + counter。
     * 这样界面上「把各条乘数连乘」就等于实际总乘数，
     * 玩家按列出来的数算出来的价**不会错**。
     * `isMultiplier` 只是给界面看的提示（这行的来源不是标签固有值）。 */
    if (setDiscount < 1) {
      breakdown.push({tag: '没凑齐整单（按零散价收）', counter: setDiscount - 1,
        isMultiplier: true});
    }
    return {
      multiplier: mult,
      requiresSet: requiresSet,
      qualityFloor: qualityFloor,
      installment: installment,
      prefer: prefer,
      /* 缺陷 D74：逐标签的贡献（新增）。 */
      breakdown: breakdown
    };
  }

  /* 缺陷 D86：柜台的**按件**标签调整 —— 单一来源。
   *
   * 两条按件生效的标签规则以前是**内联**在 shop.js 的算价循环里的：
   *
   *   if (tagBonus.qualityFloor > 0) {
   *     var q = ...;
   *     if (q < tagBonus.qualityFloor) itemValue *= 0.7;   ← 写死
   *   }
   *   if (tagBonus.prefer && ...) itemValue *= 1.06;        ← 写死
   *
   * 机制是真的（D58 立的，D52 的「按件不连坐」守着它），
   * 但写死带来两个后果：
   *
   *   ① **界面拿不到这两个数** —— 于是「只收品质 3 以上的货」
   *      这句话只说了**准入**，没说**价格后果**：
   *      玩家以为不合格的货他不收，实际上他照收，只按七折计价。
   *      而偏好品类那条（农场主要 food/water/medicine、+6%）
   *      连准入条件都没写 —— 玩家看得见「农场主」三个字，
   *      却不知道它意味着什么。
   *
   *   ② **抄一份就会走散** —— 这正是 D61 的教训。
   *      这两个系数跟 D84 那八个乘数是同一族的病。
   *
   * 所以把两条规则收进这里，做成一个纯函数：
   *
   *   counterItemAdjustments(npc, item, ctx) → {
   *     multiplier,               按件总乘数（两条规则连乘）
   *     qualityFloor,             门槛（0 = 没有门槛）
   *     qualityPenalty,           门槛造成的折价（1.0 = 没被折）
   *     belowFloor,               这一件是不是低于门槛
   *     prefer,                   偏好品类列表（null = 没有偏好）
   *     preferBonus,              偏好造成的加成（1.0 = 没加成）
   *     preferred,                这一件是不是对味的
   *     notes: [{key, label, value, tone}]
   *   }
   *
   * 【PRNG 契约】纯算术，绝不抽随机数。 */
  var TAG_QUALITY_FLOOR_PENALTY = 0.7;  /* 低于品质门槛：按次品价收（七折） */
  var TAG_PREFER_BONUS         = 1.06; /* 命中偏好品类：按件加成 6% */

  /* 一件货在某位商旅那里受到哪些按件调整。
   *
   * ctx: {qualityFloor, prefer} —— 柜台侧已经把 counterTagBonus 算好了，
   * 直接传进来，避免这里再读一遍 npc.tags（那是两处口径）。
   *
   * 【PRNG 契约】不抽随机数。 */
  function counterItemAdjustments(npc, item, ctx) {
    var c = ctx || {};
    var qualityFloor = (typeof c.qualityFloor === 'number' && isFinite(c.qualityFloor))
      ? c.qualityFloor : 0;
    var prefer = Array.isArray(c.prefer) && c.prefer.length ? c.prefer : null;
    var notes = [];

    /* ① 品质门槛（「指定规格」）。
     * 门槛之上的货**不受影响** —— 这跟 D58 的契约一致：
     * 「一件够格的货不该被门槛打折」。 */
    var belowFloor = false;
    var qualityPenalty = 1.0;
    if (qualityFloor > 0 && item) {
      var q = (typeof item.quality === 'number') ? item.quality : 3;
      if (q < qualityFloor) {
        belowFloor = true;
        qualityPenalty = TAG_QUALITY_FLOOR_PENALTY;
        notes.push({
          key: 'qualityFloor',
          label: '品质 ' + q + ' 低于他要求的 ' + qualityFloor,
          value: qualityPenalty,
          tone: 'bad'
        });
      }
    }

    /* ② 偏好品类（农场主/工程师/酿酒师/工地采购）。
     * 命中的话按件加成 —— 系数很小，不会把行情掀翻，
     * 只是让「找对的人卖对的货」比「随便找个人卖」多赚一点。 */
    var preferred = false;
    var preferBonus = 1.0;
    if (prefer && item && typeof item.category === 'string' &&
        prefer.indexOf(item.category) !== -1) {
      preferred = true;
      preferBonus = TAG_PREFER_BONUS;
      notes.push({
        key: 'prefer',
        label: '正对他要的品类',
        value: preferBonus,
        tone: 'good'
      });
    }

    return {
      multiplier: qualityPenalty * preferBonus,
      qualityFloor: qualityFloor,
      qualityPenalty: qualityPenalty,
      belowFloor: belowFloor,
      prefer: prefer,
      preferBonus: preferBonus,
      preferred: preferred,
      notes: notes
    };
  }

  /* 派遣时的体力折扣：高体力的人出门更省劲。
   * 返回系数（越小越省）。默认 1.0。 */
  function dispatchStaminaFactor(npc) {
    var tags = (npc && npc.tags) || [];
    var f = 1.0;
    for (var i = 0; i < tags.length; i++) {
      var eff = TAG_EFFECTS[tags[i]];
      if (eff && typeof eff.dispatchStamina === 'number') f *= eff.dispatchStamina;
    }
    return f;
  }

  /* 派遣时的空手率修正：武装/可靠/不可靠。
   * 返回**加法修正量**（不是乘数）—— 因为档位本身的空手率
   * 是一个概率，加一个百分点比乘一个系数更直观。
   * 修正后必须落在 [0, 0.95] 内。 */
  function dispatchEmptyFactor(npc) {
    var tags = (npc && npc.tags) || [];
    var delta = 0;
    for (var i = 0; i < tags.length; i++) {
      var eff = TAG_EFFECTS[tags[i]];
      if (eff && typeof eff.dispatchEmpty === 'number') delta += eff.dispatchEmpty;
    }
    return Math.max(-0.9, Math.min(0.9, delta));
  }

  /* 派遣时的品质修正：可靠/不可靠/擅长搜索。 */
  function dispatchQualityFactor(npc) {
    var tags = (npc && npc.tags) || [];
    var d = 0;
    for (var i = 0; i < tags.length; i++) {
      var eff = TAG_EFFECTS[tags[i]];
      if (eff && typeof eff.dispatchQuality === 'number') d += eff.dispatchQuality;
    }
    return d;
  }

  /* 派遣战利品的品类偏好（对应哪些 category）。
   * 返回 {categories:[...]} —— 供 core 侧偏置战利品池。 */
  function dispatchLootBias(npc) {
    var tags = (npc && npc.tags) || [];
    var cats = [];
    for (var i = 0; i < tags.length; i++) {
      var eff = TAG_EFFECTS[tags[i]];
      if (!eff) continue;
      if (eff.lootCategory && cats.indexOf(eff.lootCategory) === -1) cats.push(eff.lootCategory);
      if (eff.lootCategory2 && cats.indexOf(eff.lootCategory2) === -1) cats.push(eff.lootCategory2);
    }
    return {categories: cats};
  }

  /* 缺陷 D77：派遣标签的**后果**必须能一句话说清。
   *
   * 以前这些后果分散在四个函数里（dispatchStaminaFactor /
   * dispatchEmptyFactor / dispatchQualityFactor / dispatchLootBias），
   * 每个只管一维，而**没有任何一个函数把它们合起来**。
   *
   * 结果是：界面上要么不显示，要么只能显示标签的名字。
   * 玩家在派遣面板上看到一颗写着「老山猫」的芯片，
   * 不知道他空手率低 4 个百分点、带回的货品质高 1 级、
   * 而且挖药比一般人熟练 —— 这些**全是真的**，一个都看不见。
   *
   * 现在合成一个结构化摘要（纯查表，不抽随机数）：
   *   {
   *     staminaFactor: 0.7,          // 体力乘数（<1 = 更省）
   *     emptyDelta: -0.08,           // 空手率偏移
   *     qualityShift: 1,             // 品质偏移
   *     lootCategories: ['medicine'],// 擅长的品类
   *     effects: [ {tag:'武装', kind:'empty', value:-0.08, text:'空手率 -8 个百分点'}, ... ]
   *   }
   *
   * effects 是**逐标签**的明细 —— 跟 D74 柜台侧的 tagBreakdown 一个路子：
   * 玩家要看到「哪个标签贡献了什么」，而不是一个合计数。
   *
   * 【PRNG 契约】纯查表，一个随机数都不抽。 */
  function dispatchTagSummary(npc) {
    var tags = (npc && npc.tags) || [];
    var summary = {
      staminaFactor: dispatchStaminaFactor(npc),
      emptyDelta: dispatchEmptyFactor(npc),
      qualityShift: dispatchQualityFactor(npc),
      lootCategories: dispatchLootBias(npc).categories,
      effects: []
    };
    for (var i = 0; i < tags.length; i++) {
      var tag = tags[i];
      var eff = TAG_EFFECTS[tag];
      if (!eff) continue;
      if (typeof eff.dispatchStamina === 'number') {
        summary.effects.push({
          tag: tag, kind: 'stamina', value: eff.dispatchStamina,
          text: '体力 ×' + eff.dispatchStamina.toFixed(2)
        });
      }
      if (typeof eff.dispatchEmpty === 'number') {
        var pct = Math.round(eff.dispatchEmpty * 100);
        summary.effects.push({
          tag: tag, kind: 'empty', value: eff.dispatchEmpty,
          text: '空手率 ' + (pct > 0 ? '+' : '') + pct + ' 个百分点'
        });
      }
      if (typeof eff.dispatchQuality === 'number') {
        var q = eff.dispatchQuality;
        summary.effects.push({
          tag: tag, kind: 'quality', value: q,
          text: '带回的货品质 ' + (q > 0 ? '+' : '') + q + ' 级'
        });
      }
      var cats = [];
      if (eff.lootCategory) cats.push(eff.lootCategory);
      if (eff.lootCategory2) cats.push(eff.lootCategory2);
      if (cats.length) {
        summary.effects.push({
          tag: tag, kind: 'loot', value: cats.slice(),
          text: '更常带回 ' + cats.join('、')
        });
      }
    }
    return summary;
  }

  // ── 5. createReputation() ────────────────────────────────────────────────
  // FACTIONS 定义在上面（与 ROLE_FACTION_TAG 同一张表）。

  function createReputation(){
    var rep={overall:0,factions:{}};
    FACTIONS.forEach(function(f){rep.factions[f]=0;});
    return rep;
  }

  // effect: {overall?, factions?:{阵营:delta}}
  function applyEffect(rep,effect){
    if(!rep||!effect)return;
    // 旧存档可能没有 factions 这个对象（或者它被写坏成非对象）。
    // 不补的话 applyEffect 会在 rep.factions[f] 上抛 TypeError，
    // 整个日结算连带崩掉 —— 一个可选维度不该有这么大杀伤力。
    if(!rep.factions||typeof rep.factions!=='object')rep.factions={};
    if(effect.overall)rep.overall=clamp(rep.overall+effect.overall,-100,100);
    if(effect.factions){
      Object.keys(effect.factions).forEach(function(f){
        if(rep.factions[f]===undefined)rep.factions[f]=0;
        rep.factions[f]=clamp(rep.factions[f]+effect.factions[f],-100,100);
      });
    }
  }

  /* ── 5b. 缺陷 D61：假货后果要落到**分阵营**声望上 ──────────────────
   *
   * 以前 `reputation.factions` 是一根**只涨不跌**的棘轮：
   * 全仓唯一写它的地方是「成交」处的 `+2`，
   * 而所有负面后果（当场翻脸 -5、延迟追责 -5、欠租 -10）
   * 只扣 `overall`，一分都不扣分阵营。
   *
   * 后果是什么？分阵营声望变成了**只能好看、不能难看**的装饰：
   * 它永远 ≥ 0，永远显示成一个正数或者 0。
   *
   * 而 D60 的欠条违约判定恰好写的是
   *     `willDefault = risk > 0 && factionRep < 0`
   * —— 「你在对方阵营里的名声已经烂了」。
   * `factionRep < 0` 在自然玩法里**永远不成立**，
   * 于是整个违约分支是**死代码**：
   * 分期付款的「逾期赔 N 点声望」写得清清楚楚，
   * 实际上一分都不会赔。
   *
   * 这是一个**循环依赖**：违约要靠声望为负，声望为负要靠违约才能产生。
   *
   * 修法：把假货的负面后果接到**对方的阵营**上。
   * 语义上本来就该这样 —— 卖假货给一个拾荒者，
   * 丢的是**拾荒者群体**的脸，不是执法派的。
   *
   * 后果分级（对应 resolveOutcome 的六种后果）：
   *   face   （当场翻脸）→ 对方阵营 -6：他当场就翻脸了
   *   report （举报执法队）→ 对方阵营 -8 + 执法派 -8：
   *                       事情捅到官方，官方也看你不顺眼
   *   spread （放出风声）→ 对方阵营 -5：消息在圈子里传开了
   *   note   （记在心里）→ 对方阵营 -3：他记着你，但没说出去
   *   silent / nothing / forgive → **不扣**：没人追责，凭什么扣
   *
   * 【PRNG 契约】这张表是**纯查表**，不抽随机数。
   *
   * 为什么要单独放一张表，而不是在 shop.js 里 if-else：
   *   · 后果语义属于「买家怎么反应」，归 NPC 层；
   *   · shop.js 只负责把结果写进声望，避免两处各写一份规则；
   *   · 静态审计能直接对着这张表核对「每种会追责的后果都有分阵营后果」。
   */
  var FACTION_CONSEQUENCE = {
    face:   {self: -6, other: 0},
    report: {self: -8, other: -8},
    spread: {self: -5, other: 0},
    note:   {self: -3, other: 0}
  };
  /* 「举报了执法队」专门针对的阵营。 */
  var LAW_ENFORCEMENT_FACTION = '执法派';

  /* 缺陷 D61：算出一次假货后果对应的**分阵营**声望影响。
   *
   * 返回 {factions: {阵营: delta}} 或 null（不该扣）。
   *   factions.self  = 对方（买家）所属阵营
   *   factions.other = 第三方阵营（目前只有「举报」会牵连执法派）
   *
   * 三个必须守住的性质：
   *   1. **只有会追责的后果才扣**（silent / nothing / forgive 返回 null）；
   *   2. **每个 delta 都必须是负数** —— 这是「棘轮」被拆掉的关键：
   *      只要有一处能扣，这条曲线就不是单调的；
   *   3. **阵营名必须真实存在** —— 写不存在的键等于这笔账被静默丢掉，
   *      那比不扣还糟：注释说扣了，代码没扣。
   */
  function factionConsequence(outcome, faction) {
    var rule = FACTION_CONSEQUENCE[outcome];
    if (!rule) return null;                       // 不追责 = 不扣
    if (!faction || FACTIONS.indexOf(faction) === -1) return null;

    var effect = {};
    if (rule.self) {
      effect[faction] = (effect[faction] || 0) + rule.self;
    }
    /* 举报会牵连执法派 —— 但同一个阵营不能被扣两次。 */
    if (rule.other && rule.other !== faction &&
        FACTIONS.indexOf(LAW_ENFORCEMENT_FACTION) !== -1) {
      effect[LAW_ENFORCEMENT_FACTION] =
        (effect[LAW_ENFORCEMENT_FACTION] || 0) + rule.other;
    }
    /* 一个键都没有 = 这笔后果不影响任何阵营。 */
    var keys = Object.keys(effect);
    if (!keys.length) return null;
    return {factions: effect};
  }

  /* ── 5c. 缺陷 D62：总体声誉 → 议价系数 ────────────────────────────
   *
   * 缺陷 D61 修的是「分阵营声望只涨不跌」。
   * 这一条查的是**总体声誉**（reputation.overall）：
   * 全仓扣它的地方有四处（当场翻脸 -5、延迟追责 -5、欠租 -10、烂账 -risk），
   * 界面顶部还挂着一个「声誉 N」的数字 —— 玩家看着它掉，心里是有预期的。
   *
   * 可全仓**没有任何一处读过它**（除了解锁人脉的那道正数门槛）：
   *   · 出价公式不看它
   *   · 进货价不看它
   *   · 收场判定不看它
   *   · 行情不看它
   *
   * 探针实测：把总体声誉从 0 打到 -100，
   * 出价、态度、标签系数、达成率、租金、欠债天数、收场状态 —— **全部一模一样**。
   * 于是那四次扣分是**白扣的**：玩家只丢了一个屏幕上的数字，
   * 没有任何实际后果。欠租扣 -10 尤其荒谬 ——
   * 欠租本来就是一次实打实的破产危机，却只扣了一个没用的数字。
   *
   * 修法：总体声誉接进**柜台议价系数**。
   * 语义本来就该这样 —— 没人愿意跟一个名声臭了的人做生意，
   * 他的出价自然压得低。
   *
   * 为什么接在**出价**上，而不是「收不到货」或者「直接收场」：
   *   · 出价是**连续**的：声望 -10 只压一点，-100 压很多，
   *     玩家能感觉到「我越做越难」，但不会一夕崩盘；
   *   · 它是**可预判**的：顶栏那个数字就在那儿，
   *     玩家知道自己为什么少赚；
   *   · 它不破坏节奏：不像收场那样给一个突然的死局。
   *
   * 【PRNG 契约】这是**纯查表**，不抽随机数。
   *
   * 系数表（声誉区间 → 议价系数）：
   *   ≥ +40  → 1.00（名声好，但**不加价** —— 加价会让「刷声望」变成套利）
   *   ≥  0  → 1.00
   *   ≥ -20  → 0.95
   *   ≥ -40  → 0.90
   *   ≥ -60  → 0.85
   *   ≥ -80  → 0.80
   *   < -80  → 0.75
   *
   * 为什么**正**声望不加价：
   *   声望是**扣分**用的惩罚维度。成交已经 +2 了，
   *   如果正声望还加价，玩家就会去刻意刷声望套利 ——
   *   而声望的来源是「正常成交」，那意味着每笔交易都得多赚，
   *   整个经济曲线会被撬歪。
   *   惩罚可以双侧，奖励只给「解锁人脉」这一条正数通道。
   */
  var REP_FACTOR_TABLE = [
    {min: 0,    factor: 1.00},
    {min: -20,  factor: 0.95},
    {min: -40,  factor: 0.90},
    {min: -60,  factor: 0.85},
    {min: -80,  factor: 0.80},
    {min: -100, factor: 0.75}
  ];
  var REP_FACTOR_DEFAULT = 0.75;

  /* 总体声誉 → 议价系数。纯查表，不抽随机数。
   *
   * 表必须按 min **从大到小**排，而且查表要取**第一个命中的档**。
   * 排反了会静默取错档：把表写成「从 -100 往上」，
   * 查 -10 时先命中 min=-100 那档，于是 -10 和 -100 都拿到 0.75 ——
   * 玩家掉一点点名声和掉到底，出价压得一样狠。
   * 而这种错**测不出来**：只要断言「负数 < 零」，两种排法都过。
   * 所以这里把「表的顺序」当成契约的一部分写死。 */
  function reputationFactor(overall) {
    var v = Number(overall);
    if (!isFinite(v)) return 1.0;
    if (v >= 0) return 1.0;
    for (var i = 0; i < REP_FACTOR_TABLE.length; i++) {
      if (v >= REP_FACTOR_TABLE[i].min) return REP_FACTOR_TABLE[i].factor;
    }
    return REP_FACTOR_DEFAULT;
  }

  /* 缺陷 D91：一个商旅身上能带多少**柜台乘数**。
   *
   * 以前「柜台出价能到多少」这件事没有任何一处算得出来，
   * 于是详情面板上写的是两个**界面里写死**的数（×1.3 / ×0.65）——
   * 它们不属于任何口径，也跟真实结算对不上。
   *
   * 现在要给出真实的区间，就必须知道：
   *   · 一个商旅身上能带几个**带柜台效果**的标签；
   *   · 每个标签把出价抬/压多少（TAG_EFFECTS 的 counter 偏移）。
   *
   * 这个函数就是这条口径的**唯一**出处：
   * 它按 buildDailyTags 的**同一批池子**算
   * （身份标签 1 个 + 性格 0~2 + 购物倾向 0~2），
   * 所以算出来的上下界**就是真实可能发生的上下界**，
   * 不是「理论上把每个标签都叠上去」那种吓人的数。
   *
   * 【PRNG 契约】纯查表 + 纯算术，不抽随机数。
   *
   * 返回 {min, max, maxCount}：
   *   · min / max —— 标签系数（不含身份定价、态度等别的乘数）的上下界
   *   · maxCount  —— 一个商旅身上最多能叠几个带柜台效果的标签
   */
  function counterTagBand() {
    /* 带柜台效果的标签：身份标签（固定 1 个）+ 购物倾向（0~2）。
     * 性格与能力标签不进 counter（TAG_EFFECTS 里它们没有 counter 字段）。 */
    var candidates = [];
    /* 身份标签：ROLE_IDENTITY_TAG 的全部取值。 */
    Object.keys(ROLE_IDENTITY_TAG).forEach(function (role) {
      candidates.push(ROLE_IDENTITY_TAG[role]);
    });
    /* 购物倾向：SHOPPING_TAGS 的全部取值。 */
    SHOPPING_TAGS.forEach(function (t) { candidates.push(t); });

    var withEffect = candidates.filter(function (t) {
      var eff = TAG_EFFECTS[t];
      return !!(eff && typeof eff.counter === 'number');
    });
    if (!withEffect.length) return {min: 1, max: 1, maxCount: 0};

    /* 每个标签单独能造成的极值。 */
    var singleMin = 1, singleMax = 1;
    withEffect.forEach(function (t) {
      var m = 1 + TAG_EFFECTS[t].counter;
      if (m < singleMin) singleMin = m;
      if (m > singleMax) singleMax = m;
    });
    /* 「只买套装」没凑齐整单时的零散收购折扣（下限 0.72）也是压价 ——
     * 它由 counterTagBonus 算，必须算进去，否则下界是假的。 */
    var setProbe = counterTagBonus({tags: ['只买套装']}, {wantRatio: 0});
    if (setProbe && isFinite(setProbe.multiplier) && setProbe.multiplier < singleMin) {
      singleMin = setProbe.multiplier;
    }

    /* 一个商旅身上最多叠几个带柜台效果的标签：
     * 身份标签恒 1 个，购物倾向 0~2 个 —— 但身份标签本身
     * 不一定带 counter（查 TAG_EFFECTS 才知道）。 */
    var identityHasEffect = Object.keys(ROLE_IDENTITY_TAG).some(function (role) {
      var eff = TAG_EFFECTS[ROLE_IDENTITY_TAG[role]];
      return !!(eff && typeof eff.counter === 'number');
    });
    var shoppingMax = 0;
    SHOPPING_TAGS.forEach(function (t) {
      var eff = TAG_EFFECTS[t];
      if (eff && typeof eff.counter === 'number') shoppingMax += 1;
    });
    /* 购物倾向最多 2 个（buildDailyTags 里是 0~2）。 */
    var maxCount = (identityHasEffect ? 1 : 0) + Math.min(2, shoppingMax);

    /* 上下界 = 叠满 maxCount 个**最有利的**标签。 */
    var mults = withEffect.map(function (t) { return 1 + TAG_EFFECTS[t].counter; });
    mults.sort(function (a, b) { return a - b; });
    var max = 1, min = 1;
    for (var i = 0; i < Math.min(maxCount, mults.length); i++) max *= mults[mults.length - 1 - i];
    /* 下界：叠满最不利的标签。 */
    for (var j = 0; j < Math.min(maxCount, mults.length); j++) min *= mults[j];
    /* 「只买套装」的零散收购折扣是**额外**的一层（跟别的标签相乘），
     * 它已经是 singleMin 里的一部分，这里不再叠。 */
    if (min > singleMin) min = singleMin;
    if (max < singleMax) max = singleMax;

    return {min: min, max: max, maxCount: maxCount};
  }

  // ── 6. createFeedbackQueue() ─────────────────────────────────────────────
  // 延迟反馈队列：add(entry, delay) / tick() → fired[]
  //
  // store 是可选的「外部数组」：队列直接把内容存在这个数组里，而不是
  // 存在自己的闭包里。
  //
  // 为什么要这样：早先队列内容只活在自己的闭包里，JSON.stringify 存不进去
  //（序列化出来是 {}）。于是存档里只能另开一个 fbPending 数组做中转，
  // 结算时再把 fbPending 灌回队列 —— 中转一旦和队列不同步，
  // 要么同一条反馈结算两遍（声望扣两遍），要么反馈在存档往返中彻底消失
  //（卖出假货后存盘退出重进，那 -5 就被躲掉了）。
  //
  // 改成共享同一个数组之后：
  //   · 队列和存档里存的是同一份东西，不存在「两份」也就没有「对不上」
  //   · 存档天然带着没到期的反馈，退出重进不会丢
  //   · tick() 就地改这个数组，所以存盘时倒计时也跟着走
  //
  // 调用方不传 store 时，行为和从前一致（自建闭包数组）。
  function createFeedbackQueue(store){
    var queue = Array.isArray(store) ? store : [];
    return{
      add:function(entry,delay){
        queue.push({entry:entry,countdown:delay||1});
      },
      tick:function(){
        var fired=[];
        var remaining=[];
        queue.forEach(function(item){
          item.countdown--;
          if(item.countdown<=0)fired.push(item.entry);
          else remaining.push(item);
        });
        // 就地重建，保证 queue 始终还是调用方给的那个数组。
        // 不能 queue = remaining —— 那样外部拿到的引用就断了。
        queue.length = 0;
        for (var i=0;i<remaining.length;i++) queue.push(remaining[i]);
        return fired;
      },
      size:function(){return queue.length;},
      /* 队列内容快照。调试和测试要用：直接看 queue 会被外部改动影响。 */
      peek:function(){return queue.slice();}
    };
  }

  // ── 暴露 ──────────────────────────────────────────────────────────────────
  root.WastelandNPC={
    generateNPC:generateNPC,
    buildDailyTags:buildDailyTags,
    worldForNpc:worldForNpc,
    // 世界表必须导出：界门选择器靠 WORLD_ORDER 渲染，
    // 商店侧靠 worldById 判断某个世界能不能开张。
    // 漏掉任何一个，都会变成「面板在、里面是空的」这种静默失败。
    WORLD_ORDER:WORLD_ORDER,
    PLAYABLE_WORLDS:PLAYABLE_WORLDS,
    worldById:worldById,
    evaluateTrade:evaluateTrade,
    negotiatePrice:negotiatePrice,
    resolveOutcome:resolveOutcome,
    /* 缺陷 D58：标签效果表与它派生出来的读法必须导出。
     *
     * 静态审计要靠 TAG_EFFECTS 核对「标签池里的每一个标签
     * 都有一条被读的后果」—— 这条不变量没法只看 shop.js 推出来。
     * 柜台/派遣侧则靠 counterTagBonus / dispatchStaminaFactor /
     * dispatchEmptyFactor / dispatchQualityFactor / dispatchLootBias
     * 这几个函数把标签变成**可观测的后果**。 */
    TAG_EFFECTS:TAG_EFFECTS,
    counterTagBonus:counterTagBonus,
    /* 缺陷 D86：按件的标签调整（品质门槛七折 / 偏好品类 +6%）
     * 必须由 npc.js 这一个地方算 —— shop 侧只负责调用与展示，
     * 界面侧只负责显示。抄一份就会走散（D61 的教训）。 */
    counterItemAdjustments:counterItemAdjustments,
    TAG_QUALITY_FLOOR_PENALTY:TAG_QUALITY_FLOOR_PENALTY,
    TAG_PREFER_BONUS:TAG_PREFER_BONUS,
    /* 缺陷 D91：柜台标签系数的真实上下界（一个商旅能叠几个标签 + 每个标签压多少）。
     * 详情面板的「建议零售」区间要用它 —— 不许在界面里写死。
     *
     * 同时导出 ROLE_IDENTITY_TAG：shop 侧要按**角色**算基础出价区间
     * （身份定价 × 态度 × 这个角色**必然**带的那枚身份标签），
     * 而身份标签的映射表在这里 —— 抄一份就会走散。 */
    counterTagBand:counterTagBand,
    ROLE_IDENTITY_TAG:ROLE_IDENTITY_TAG,
    dispatchStaminaFactor:dispatchStaminaFactor,
    dispatchEmptyFactor:dispatchEmptyFactor,
    dispatchQualityFactor:dispatchQualityFactor,
    dispatchLootBias:dispatchLootBias,
    /* 缺陷 D77：派遣标签后果的**合并摘要**。
     * 界面要显示「这个人带着什么好处出门」，
     * 必须有一个把所有派遣侧标签效果合起来的入口。 */
    dispatchTagSummary:dispatchTagSummary,
    createReputation:createReputation,
    applyEffect:applyEffect,
    // 阵营表必须导出：静态审计要靠它核对
    // 「每个 faction 键都有角色能落到」和「每个角色都能落到某个存在的键」。
    // 这两条不变量没法只看 shop.js 推出来 —— 死键就长在两张表的缝隙里。
    FACTIONS:FACTIONS,
    FACTION_ROLES:FACTION_ROLES,
    factionOfRole:factionOfRole,
    /* 缺陷 D61：假货后果 → 分阵营声望影响的查表与计算。
     * 必须导出：静态审计要核对「每种会追责的后果都有分阵营后果」，
     * 而这条不变量没法只看 shop.js 推出来 —— 规则就长在 NPC 层。 */
    FACTION_CONSEQUENCE:FACTION_CONSEQUENCE,
    factionConsequence:factionConsequence,
    LAW_ENFORCEMENT_FACTION:LAW_ENFORCEMENT_FACTION,
    /* 缺陷 D62：总体声誉 → 议价系数。
     * 必须导出：静态审计要核对「系数表里每档都是 ≤ 1.0 且 ≥ 0.5」，
     * 以及「正声望不加价」这条设计约束 ——
     * 它们没法只看 shop.js 推出来，因为规则就长在 NPC 层。 */
    REP_FACTOR_TABLE:REP_FACTOR_TABLE,
    reputationFactor:reputationFactor,
    createFeedbackQueue:createFeedbackQueue,
    VERSION:'1'
  };
})(typeof window!=='undefined'?window:this);
