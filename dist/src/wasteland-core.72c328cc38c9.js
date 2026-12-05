/* Wasteland Shop · core state machine · pure IIFE · no dependencies */
(function(root){
  'use strict';

  var VERSION='2';
  var SAVE_KEY='xxsxWastelandShopV1';

  /* ─── 行情冲击（缺陷 D83）────────────────────────────────────
   *
   * 每天有 MARKET_EVENT_CHANCE 的概率给某个品类挂一条冲击：
   * 缺货 / 涌入 / 断供。三条都会**精确回到基线**（基线机制 D16 修过），
   * 也就是说它们都是**临时**的。
   *
   * 而行情板只写当前系数（×1.50 / ×3.00），不写**还剩几天** ——
   * 玩家看到「食物 ×1.50」时不知道这是冲击的尾巴（明天就回落）
   * 还是刚开头（还能涨五天），于是会在高位囤货，
   * 而货到的时候行情已经回到基准。
   *
   * 以前这三组数字是**内联**在 advanceDay 里的（0.15 / _randInt(3,5) /
   * _randInt(2,3) / _randInt(5,7)），界面没法问「这个冲击还剩几天」——
   * 它只能看到 state.market 里剩下的东西。
   *
   * 现在提到常量，界面与测试都从这一处取。 */
  var MARKET_EVENT_CHANCE = 0.15;
  var MARKET_STOCKOUT_COEF = 3.0;
  var MARKET_SHOCKS = {
    /* 缺货：系数抬 50%，持续 3~5 天 */
    shortage: {delta: 0.5, duration:[3,5]},
    /* 涌入：系数压 40%，持续 2~3 天 */
    surplus:  {delta:-0.4, duration:[2,3]}
  };
  /* 彻底断供不是冲击，是**另一种**机制：系数直接钉在 3.0，
   * 持续 5~7 天，落在 market.stockout[cat] 里（不是 pendingShocks）。 */
  var MARKET_STOCKOUT_DURATION = [5,7];

  /* ─── 纯度系统 ─────────────────────────────────────────────────── */
  var PURITY_NAMES={1:'污染',2:'低纯',3:'标准',4:'净化',5:'纯净'};
  var PURITY_MULT={1:0.2,2:0.5,3:1.0,4:1.5,5:2.5};

  /* ─── 品质系统 ─────────────────────────────────────────────────── */
  var QUALITY_NAMES={1:'损坏',2:'劣质',3:'普通',4:'良好',5:'优质'};
  var QUALITY_MULT={1:0.3,2:0.6,3:1.0,4:1.4,5:2.0};
  var ORIGIN_NAMES={salvage:'拾荒所得',auction:'集装箱拍卖',trade:'贸易',craft:'自制',order:'人脉订购',unknown:'来源不明'};
  var CATEGORY_NAMES={water:'水资源',alcohol:'酒类',chemical:'化学品',food:'食物',material:'金属材料',tech:'电子科技',medicine:'药品',equipment:'装备',illegal:'违禁品',misc:'杂项',tobacco:'烟草'};

  /* ─── 品牌溢价 ───────────────────────────────────────────────────
   *
   * 缺陷 D19：品牌是**死维度**。
   * 商店侧给订购的货打上品牌（灰炉 / 重铸会 / 北脊……），
   * 代码注释也写着「品牌货按档位加价」，
   * 但 computePrice 从来没读过 item.brand ——
   * 同一款货，三个品牌、一个价；无品牌、也是一个价。
   * 玩家看到的品牌名纯粹是装饰，鉴定面板里甚至没有这一行。
   *
   * 修法：品牌在**核心定价函数**里生效。
   * 放在 core 而不是 shop，是因为估值要走的地方全都走
   * Core.computePrice —— 仓库估值、柜台议价底价、夜间失窃挑便宜的货、
   * 拍卖配货比较、界面显示的参考价。品牌溢价必须**处处一致**，
   * 放一处就够，也只需要改一处。
   *
   * 倍率表按「品牌名 → 倍率」写死。
   * 品牌一共 15 个（BRANDS 里 5 个供应商 × 3 个），
   * 所以表也是 15 行 —— 全部列出来，而不是写个「默认 1.0」。
   * 写默认值就等于默认那一档没定价 ——
   * 那正是这个缺陷当初能活下来的原因。
   */
  var BRAND_MULT={
    /* 酿造 */
    '铁砧牌':1.15,'黑砂窖藏':1.30,'旧港原酿':1.22,
    /* 药厂 */
    '白鹳':1.18,'灭菌星':1.32,'长明':1.24,
    /* 烟行 */
    '南岭红':1.12,'雾岛':1.26,'老烟枪':1.20,
    /* 五金 */
    '灰炉':1.16,'重铸会':1.28,'北脊':1.21,
    /* 罐头厂 */
    '铁皮':1.14,'军剩':1.30,'海湾':1.23
  };
  var BRAND_MULT_DEFAULT=1.0;

  /* ─── 物品目录 ─────────────────────────────────────────────────── */
  var ITEM_CATALOG={
    /* ── 水类 ── */
    water_cup:           {name:'一次性水杯100ml',      category:'water',    subtype:'water',    basePrice:3,   w:1,h:1,puritySystem:true, expiryDays:null, icon:'🥤',tags:['liquid','container']},
    water_bottle_500:    {name:'矿泉水500ml塑料瓶',    category:'water',    subtype:'water',    basePrice:15,  w:1,h:1,puritySystem:true, expiryDays:null, icon:'💧',tags:['liquid','water']},
    water_bottle_2l:     {name:'矿泉水2L',             category:'water',    subtype:'water',    basePrice:28,  w:1,h:2,puritySystem:true, expiryDays:null, icon:'🪣',tags:['liquid','water']},
    water_bucket_5l:     {name:'桶装水5L铁桶',         category:'water',    subtype:'water',    basePrice:55,  w:2,h:2,puritySystem:true, expiryDays:null, icon:'🪣',tags:['liquid','water','heavy']},
    water_industrial_10l:{name:'工业用水10L',           category:'water',    subtype:'water',    basePrice:35,  w:2,h:2,puritySystem:true, expiryDays:null, icon:'🛢️',tags:['liquid','industrial']},
    water_distilled_500: {name:'蒸馏水500ml医用瓶',    category:'water',    subtype:'water',    basePrice:40,  w:1,h:1,puritySystem:true, expiryDays:null, icon:'⚗️',tags:['liquid','medical']},
    water_filtered_1l:   {name:'过滤水1L铝壶',         category:'water',    subtype:'water',    basePrice:22,  w:1,h:1,puritySystem:true, expiryDays:null, icon:'🍶',tags:['liquid','water']},
    /* ── 酒类 ── */
    vodka_500:           {name:'伏特加500ml',           category:'alcohol',  subtype:'spirits',  basePrice:80,  w:1,h:1,puritySystem:true, expiryDays:null, icon:'🍾',tags:['liquid','alcohol'],agedDays:0},
    vodka_1l:            {name:'伏特加1L',              category:'alcohol',  subtype:'spirits',  basePrice:150, w:1,h:2,puritySystem:true, expiryDays:null, icon:'🍾',tags:['liquid','alcohol'],agedDays:0},
    whisky_700:          {name:'威士忌700ml',           category:'alcohol',  subtype:'spirits',  basePrice:200, w:1,h:2,puritySystem:true, expiryDays:null, icon:'🥃',tags:['liquid','alcohol','aging'],agedDays:0},
    beer_can:            {name:'啤酒330ml铁罐',         category:'alcohol',  subtype:'beer',     basePrice:12,  w:1,h:1,puritySystem:true, expiryDays:180,  icon:'🍺',tags:['liquid','alcohol'],agedDays:0},
    moonshine_500:       {name:'私酿白酒500ml',         category:'alcohol',  subtype:'spirits',  basePrice:45,  w:1,h:1,puritySystem:true, expiryDays:null, icon:'🍶',tags:['liquid','alcohol','illicit'],agedDays:0},
    industrial_alcohol_5l:{name:'工业酒精5L铁桶',      category:'alcohol',  subtype:'chemical', basePrice:60,  w:1,h:2,puritySystem:true, expiryDays:null, icon:'🛢️',tags:['liquid','chemical'],agedDays:0},
    wine_750:            {name:'红酒750ml',             category:'alcohol',  subtype:'wine',     basePrice:180, w:1,h:2,puritySystem:true, expiryDays:null, icon:'🍷',tags:['liquid','alcohol','aging'],agedDays:0},
    rice_wine_500:       {name:'米酒500ml陶瓷瓶',      category:'alcohol',  subtype:'wine',     basePrice:65,  w:1,h:1,puritySystem:true, expiryDays:null, icon:'🍶',tags:['liquid','alcohol','aging'],agedDays:0},
    brandy_500:          {name:'白兰地500ml',           category:'alcohol',  subtype:'spirits',  basePrice:250, w:1,h:2,puritySystem:true, expiryDays:null, icon:'🥂',tags:['liquid','alcohol','aging'],agedDays:0},
    /* ── 烟草类 ── */
    cigarette_pack:      {name:'香烟1包20支',           category:'tobacco',  subtype:'cigarette',basePrice:30,  w:1,h:1,puritySystem:false,expiryDays:730,  icon:'🚬',tags:['tobacco','consumer']},
    cigarette_carton:    {name:'香烟1条10包',           category:'tobacco',  subtype:'cigarette',basePrice:260, w:1,h:2,puritySystem:false,expiryDays:730,  icon:'🚬',tags:['tobacco','consumer','bulk']},
    rolling_tobacco:     {name:'散装烟丝100g',          category:'tobacco',  subtype:'loose',    basePrice:45,  w:1,h:1,puritySystem:false,expiryDays:365,  icon:'🚬',tags:['tobacco','loose']},
    cigar_box:           {name:'雪茄礼盒',              category:'tobacco',  subtype:'cigar',    basePrice:320, w:1,h:2,puritySystem:false,expiryDays:730,  icon:'🚬',tags:['tobacco','cigar','luxury']},
    chewing_tobacco:     {name:'嚼烟块',                category:'tobacco',  subtype:'chew',     basePrice:20,  w:1,h:1,puritySystem:false,expiryDays:540,  icon:'🚬',tags:['tobacco','chew']},
    tobacco_leaf:        {name:'烟叶500g',              category:'tobacco',  subtype:'leaf',     basePrice:25,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🍂',tags:['tobacco','material','agriculture']},
    vape_pen:            {name:'电子烟',                category:'tobacco',  subtype:'vape',     basePrice:120, w:1,h:1,puritySystem:false,expiryDays:null, icon:'💨',tags:['tobacco','device','modern']},
    /* ── 工业液体 ── */
    fuel_jerrycan_5l:    {name:'燃油5L铁桶',           category:'chemical', subtype:'fuel',     basePrice:90,  w:1,h:2,puritySystem:true, expiryDays:null, icon:'⛽',tags:['liquid','fuel','flammable']},
    acid_1l:             {name:'硫酸1L玻璃瓶',         category:'chemical', subtype:'acid',     basePrice:70,  w:1,h:1,puritySystem:true, expiryDays:null, icon:'⚗️',tags:['liquid','hazard','corrosive']},
    lubricant_500:       {name:'机油500ml',             category:'chemical', subtype:'lubricant',basePrice:35,  w:1,h:1,puritySystem:true, expiryDays:null, icon:'🛢️',tags:['liquid','industrial']},
    solvent_1l:          {name:'溶剂1L',                category:'chemical', subtype:'solvent',  basePrice:45,  w:1,h:1,puritySystem:true, expiryDays:null, icon:'🧪',tags:['liquid','chemical']},
    coolant_2l:          {name:'冷却液2L',              category:'chemical', subtype:'coolant',  basePrice:40,  w:1,h:1,puritySystem:true, expiryDays:null, icon:'🧊',tags:['liquid','industrial']},
    bleach_1l:           {name:'漂白水1L',              category:'chemical', subtype:'bleach',   basePrice:25,  w:1,h:1,puritySystem:true, expiryDays:null, icon:'🧴',tags:['liquid','chemical','cleaning']},
    glycerin_500:        {name:'甘油500ml',             category:'chemical', subtype:'glycerin', basePrice:55,  w:1,h:1,puritySystem:true, expiryDays:null, icon:'🧪',tags:['liquid','chemical','medical']},
    /* ── 食物类 ── */
    canned_meat:         {name:'午餐肉罐头340g',        category:'food',     subtype:'canned',   basePrice:25,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🥫',tags:['food','canned','nonperishable']},
    canned_fish:         {name:'鱼罐头200g',            category:'food',     subtype:'canned',   basePrice:20,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🥫',tags:['food','canned']},
    canned_beans:        {name:'豆类罐头400g',          category:'food',     subtype:'canned',   basePrice:18,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🥫',tags:['food','canned']},
    canned_fruit:        {name:'水果罐头300g',          category:'food',     subtype:'canned',   basePrice:22,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🥫',tags:['food','canned']},
    canned_vegetable:    {name:'蔬菜罐头350g',          category:'food',     subtype:'canned',   basePrice:16,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🥫',tags:['food','canned']},
    canned_stew:         {name:'炖肉罐头500g',          category:'food',     subtype:'canned',   basePrice:35,  w:1,h:2,puritySystem:false,expiryDays:null, icon:'🥘',tags:['food','canned']},
    hardtack:            {name:'压缩饼干500g铝箔',      category:'food',     subtype:'dry',      basePrice:30,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🍪',tags:['food','dry','nonperishable']},
    energy_bar:          {name:'能量棒x5铝箔包',        category:'food',     subtype:'dry',      basePrice:35,  w:1,h:1,puritySystem:false,expiryDays:730,  icon:'🍫',tags:['food','dry']},
    instant_rice:        {name:'真空米饭200g',          category:'food',     subtype:'dry',      basePrice:18,  w:1,h:1,puritySystem:false,expiryDays:180,  icon:'🍚',tags:['food','dry']},
    dried_mushroom:      {name:'干蘑菇100g布袋',        category:'food',     subtype:'dry',      basePrice:28,  w:1,h:1,puritySystem:false,expiryDays:365,  icon:'🍄',tags:['food','dry']},
    jerky:               {name:'干肉条200g',            category:'food',     subtype:'dry',      basePrice:40,  w:1,h:1,puritySystem:false,expiryDays:365,  icon:'🥩',tags:['food','dry']},
    salt_bag:            {name:'盐1kg',                 category:'food',     subtype:'spice',    basePrice:20,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🧂',tags:['food','spice','nonperishable']},
    sugar_bag:           {name:'糖500g',                category:'food',     subtype:'spice',    basePrice:15,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🍬',tags:['food','spice']},
    coffee_powder:       {name:'咖啡粉200g',            category:'food',     subtype:'beverage', basePrice:55,  w:1,h:1,puritySystem:false,expiryDays:365,  icon:'☕',tags:['food','beverage']},
    fresh_vegetable:     {name:'新鲜蔬菜500g',          category:'food',     subtype:'fresh',    basePrice:20,  w:1,h:1,puritySystem:false,expiryDays:3,    icon:'🥦',tags:['food','fresh','perishable']},
    potato_bag:          {name:'土豆2kg',               category:'food',     subtype:'fresh',    basePrice:30,  w:1,h:2,puritySystem:false,expiryDays:30,   icon:'🥔',tags:['food','fresh']},
    sprouted_potato:     {name:'发芽土豆500g',          category:'food',     subtype:'fresh',    basePrice:5,   w:1,h:1,puritySystem:false,expiryDays:5,    icon:'🥔',tags:['food','fresh','damaged']},
    bread_loaf:          {name:'面包',                  category:'food',     subtype:'baked',    basePrice:25,  w:1,h:1,puritySystem:false,expiryDays:5,    icon:'🍞',tags:['food','baked','perishable']},
    protein_powder:      {name:'蛋白粉500g',            category:'food',     subtype:'supplement',basePrice:80, w:1,h:1,puritySystem:false,expiryDays:730,  icon:'💪',tags:['food','supplement']},
    vitamin_pack:        {name:'综合维生素x30片',       category:'food',     subtype:'supplement',basePrice:45, w:1,h:1,puritySystem:false,expiryDays:730,  icon:'💊',tags:['food','supplement','medicine']},
    ration_pack:         {name:'军用口粮密封包',        category:'food',     subtype:'ration',   basePrice:90,  w:1,h:2,puritySystem:false,expiryDays:null, icon:'🎁',tags:['food','military','nonperishable']},
    spice_pack:          {name:'综合香料包',            category:'food',     subtype:'spice',    basePrice:18,  w:1,h:1,puritySystem:false,expiryDays:365,  icon:'🌶️',tags:['food','spice']},
    cooking_oil_500:     {name:'食用油500ml',           category:'food',     subtype:'oil',      basePrice:30,  w:1,h:1,puritySystem:false,expiryDays:365,  icon:'🫙',tags:['food','liquid']},
    /* ── 金属/材料 ── */
    iron_ingot_1kg:      {name:'铁锭1kg',               category:'material', subtype:'metal',    basePrice:20,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🔩',tags:['metal','craft']},
    iron_ingot_5kg:      {name:'铁锭5kg',               category:'material', subtype:'metal',    basePrice:95,  w:1,h:2,puritySystem:false,expiryDays:null, icon:'🔩',tags:['metal','craft','heavy']},
    copper_pipe_30:      {name:'铜管30cm',              category:'material', subtype:'metal',    basePrice:35,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🪛',tags:['metal','pipe']},
    copper_pipe_1m:      {name:'铜管1m',                category:'material', subtype:'metal',    basePrice:110, w:1,h:2,puritySystem:false,expiryDays:null, icon:'🪛',tags:['metal','pipe']},
    aluminum_sheet:      {name:'铝板20x20cm',           category:'material', subtype:'metal',    basePrice:45,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🪤',tags:['metal','sheet']},
    screw_bag:           {name:'螺丝螺母套装',          category:'material', subtype:'hardware', basePrice:15,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🔧',tags:['hardware','craft']},
    copper_wire:         {name:'废铜线卷',              category:'material', subtype:'metal',    basePrice:25,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🪡',tags:['metal','wire','electrical']},
    lead_block:          {name:'铅块500g',              category:'material', subtype:'metal',    basePrice:30,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'⬛',tags:['metal','heavy']},
    steel_pipe_50:       {name:'钢管50cm',              category:'material', subtype:'metal',    basePrice:40,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🪛',tags:['metal','pipe']},
    spring_pack:         {name:'弹簧x10',               category:'material', subtype:'hardware', basePrice:22,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🌀',tags:['hardware','mechanical']},
    tin_sheet:           {name:'锡板10x10cm',           category:'material', subtype:'metal',    basePrice:18,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🪤',tags:['metal','sheet']},
    brass_rod:           {name:'黄铜棒20cm',            category:'material', subtype:'metal',    basePrice:48,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🔑',tags:['metal','rod']},
    magnet:              {name:'强磁铁',                category:'material', subtype:'hardware', basePrice:35,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🧲',tags:['hardware','magnetic']},
    chain_1m:            {name:'铁链1m',                category:'material', subtype:'metal',    basePrice:38,  w:1,h:2,puritySystem:false,expiryDays:null, icon:'⛓️',tags:['metal','chain']},
    bearing_pack:        {name:'轴承x4',                category:'material', subtype:'hardware', basePrice:55,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'⚙️',tags:['hardware','mechanical']},
    steel_ball_pack:     {name:'钢珠x20',               category:'material', subtype:'hardware', basePrice:28,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'⚫',tags:['hardware','ammo']},
    wire_mesh:           {name:'铁丝网30x30',           category:'material', subtype:'metal',    basePrice:20,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🕸️',tags:['metal','mesh']},
    rivets_bag:          {name:'铆钉包',                category:'material', subtype:'hardware', basePrice:12,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🔩',tags:['hardware','craft']},
    /* ── 电子类 ── */
    battery_aa:          {name:'5号电池x4',             category:'tech',     subtype:'battery',  basePrice:18,  w:1,h:1,puritySystem:false,expiryDays:1825,icon:'🔋',tags:['tech','power']},
    battery_large:       {name:'大号锂电池',            category:'tech',     subtype:'battery',  basePrice:45,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🔋',tags:['tech','power']},
    battery_flat:        {name:'平板电池',              category:'tech',     subtype:'battery',  basePrice:80,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🔋',tags:['tech','power']},
    solar_panel_small:   {name:'小型太阳能板',          category:'tech',     subtype:'solar',    basePrice:120, w:1,h:2,puritySystem:false,expiryDays:null, icon:'☀️',tags:['tech','power','solar']},
    solar_panel_mid:     {name:'中型太阳能板',          category:'tech',     subtype:'solar',    basePrice:280, w:2,h:2,puritySystem:false,expiryDays:null, icon:'☀️',tags:['tech','power','solar']},
    circuit_board:       {name:'电路板完整',            category:'tech',     subtype:'board',    basePrice:65,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'💻',tags:['tech','electronics']},
    circuit_board_broken:{name:'电路板碎片',            category:'tech',     subtype:'board',    basePrice:20,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'💻',tags:['tech','junk','electronics']},
    led_strip:           {name:'LED灯条1m',             category:'tech',     subtype:'lighting', basePrice:30,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'💡',tags:['tech','lighting']},
    radio_module:        {name:'无线电模块',            category:'tech',     subtype:'radio',    basePrice:90,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'📡',tags:['tech','communication']},
    motion_sensor:       {name:'运动传感器',            category:'tech',     subtype:'sensor',   basePrice:75,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'👁️',tags:['tech','sensor']},
    capacitor_pack:      {name:'电容x10',               category:'tech',     subtype:'component',basePrice:25,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'⚡',tags:['tech','component']},
    transistor_pack:     {name:'晶体管x20',             category:'tech',     subtype:'component',basePrice:20,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'⚡',tags:['tech','component']},
    usb_hub:             {name:'USB集线器',             category:'tech',     subtype:'connector',basePrice:55,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🔌',tags:['tech','connector']},
    antenna:             {name:'短波天线',              category:'tech',     subtype:'radio',    basePrice:85,  w:1,h:2,puritySystem:false,expiryDays:null, icon:'📡',tags:['tech','communication']},
    thermostat:          {name:'温控器',                category:'tech',     subtype:'sensor',   basePrice:70,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🌡️',tags:['tech','sensor']},
    power_inverter:      {name:'逆变器',                category:'tech',     subtype:'power',    basePrice:160, w:1,h:2,puritySystem:false,expiryDays:null, icon:'⚡',tags:['tech','power']},
    relay_module:        {name:'继电器模块',            category:'tech',     subtype:'component',basePrice:38,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'⚙️',tags:['tech','component']},
    voltage_meter:       {name:'万用表',                category:'tech',     subtype:'tool',     basePrice:95,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'📏',tags:['tech','tool']},
    /* ── 医疗类 ── */
    bandage_roll:        {name:'绷带卷',                category:'medicine', subtype:'bandage',  basePrice:25,  w:1,h:1,puritySystem:false,expiryDays:1825,icon:'🩹',tags:['medicine','first-aid']},
    gauze_pack:          {name:'纱布包',                category:'medicine', subtype:'bandage',  basePrice:18,  w:1,h:1,puritySystem:false,expiryDays:1825,icon:'🩹',tags:['medicine','first-aid']},
    antiseptic_100:      {name:'碘伏100ml',             category:'medicine', subtype:'antiseptic',basePrice:35, w:1,h:1,puritySystem:false,expiryDays:730,  icon:'🧴',tags:['medicine','antiseptic']},
    saline_500:          {name:'生理盐水500ml',         category:'medicine', subtype:'fluid',    basePrice:50,  w:1,h:1,puritySystem:false,expiryDays:730,  icon:'💉',tags:['medicine','fluid']},
    /* 缺陷 D64：painkiller 的本体定义原来在这里 ——
     * 它和扩展包 D 那条同名，后者覆盖了它。
     *
     * 现在两条**合并成一条**，并且**留在本体这个位置** ——
     * 位置不能挪：目录的键顺序会决定物品在列表里的排序，
     * 挪到扩展包 D 段去会让它在药品类里的次序整个变掉
     * （实测会连带弄坏「指定规格」按件计价的回归）。
     * 留在原位，顺序不变，只有属性变全了。 */
    painkiller:          {name:'强效止痛片',           category:'medicine', subtype:'pill',    basePrice:85,  w:1,h:1,puritySystem:false,expiryDays:365,  icon:'⚪',tags:['medicine','pill','pain','drug']},
    antibiotic:          {name:'抗生素x10片',           category:'medicine', subtype:'drug',     basePrice:80,  w:1,h:1,puritySystem:false,expiryDays:730,  icon:'💊',tags:['medicine','drug','prescription']},
    tetanus_vaccine:     {name:'破伤风疫苗注射器',     category:'medicine', subtype:'vaccine',  basePrice:120, w:1,h:1,puritySystem:false,expiryDays:365,  icon:'💉',tags:['medicine','vaccine']},
    antidote:            {name:'解毒血清1ml',           category:'medicine', subtype:'antidote', basePrice:300, w:1,h:1,puritySystem:false,expiryDays:180,  icon:'🧪',tags:['medicine','rare','antidote']},
    sleeping_pill:       {name:'安眠药x10管制',        category:'medicine', subtype:'controlled',basePrice:60, w:1,h:1,puritySystem:false,expiryDays:1095,icon:'💊',tags:['medicine','controlled']},
    /* 缺陷 D64：stimulant 的本体定义原来在这里 ——
     * 它和扩展包 D 那条同名，后者覆盖了它，
     * 连 'illegal' 标签一起吃掉，于是管制兴奋剂不违法了。
     *
     * 现在两条合并成一条，同样**留在本体这个位置**（顺序不能挪）。 */
    stimulant:           {name:'兴奋剂针管制',         category:'medicine', subtype:'controlled',basePrice:200,w:1,h:1,puritySystem:false,expiryDays:365,  icon:'💉',tags:['medicine','controlled','illegal','injectable','stimulant']},
    morphine:            {name:'吗啡针管制',           category:'medicine', subtype:'controlled',basePrice:400,w:1,h:1,puritySystem:false,expiryDays:365,  icon:'💉',tags:['medicine','controlled','illegal']},
    vitamin_c:           {name:'维生素Cx100片',        category:'medicine', subtype:'vitamin',  basePrice:30,  w:1,h:1,puritySystem:false,expiryDays:1095,icon:'💊',tags:['medicine','vitamin']},
    water_purifier_tablet:{name:'净水片x20',           category:'medicine', subtype:'purifier', basePrice:28,  w:1,h:1,puritySystem:false,expiryDays:1825,icon:'💧',tags:['medicine','purifier','survival']},
    surgical_kit:        {name:'外科手术包',           category:'medicine', subtype:'kit',      basePrice:280, w:1,h:2,puritySystem:false,expiryDays:1825,icon:'🩺',tags:['medicine','surgery','kit']},
    radiation_pill:      {name:'碘化钾片x30',          category:'medicine', subtype:'radiation',basePrice:90,  w:1,h:1,puritySystem:false,expiryDays:1825,icon:'☢️',tags:['medicine','radiation','survival']},
    first_aid_kit:       {name:'急救包',               category:'medicine', subtype:'kit',      basePrice:150, w:1,h:2,puritySystem:false,expiryDays:1825,icon:'🩺',tags:['medicine','kit','first-aid']},
    eye_drops:           {name:'眼药水10ml',           category:'medicine', subtype:'eye',      basePrice:25,  w:1,h:1,puritySystem:false,expiryDays:365,  icon:'👁️',tags:['medicine','eye']},
    fever_reducer:       {name:'退烧药x15',            category:'medicine', subtype:'drug',     basePrice:35,  w:1,h:1,puritySystem:false,expiryDays:1095,icon:'💊',tags:['medicine','drug']},
    /* ── 工具/装备 ── */
    multitool:           {name:'多功能刀',             category:'equipment',subtype:'tool',     basePrice:80,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🔪',tags:['tool','survival','multi']},
    wrench:              {name:'扳手',                 category:'equipment',subtype:'tool',     basePrice:45,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🔧',tags:['tool','repair']},
    pliers:              {name:'钳子',                 category:'equipment',subtype:'tool',     basePrice:40,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🔧',tags:['tool','repair']},
    soldering_iron:      {name:'焊枪',                 category:'equipment',subtype:'tool',     basePrice:110, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🔥',tags:['tool','electronics']},
    water_tester:        {name:'水质检测仪',           category:'equipment',subtype:'instrument',basePrice:150,w:1,h:1,puritySystem:false,expiryDays:null, icon:'🧪',tags:['tool','instrument','water']},
    geiger:              {name:'辐射计',               category:'equipment',subtype:'instrument',basePrice:200,w:1,h:1,puritySystem:false,expiryDays:null, icon:'☢️',tags:['tool','instrument','radiation']},
    magnifier:           {name:'放大镜',               category:'equipment',subtype:'tool',     basePrice:30,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🔍',tags:['tool','optics']},
    balance_scale:       {name:'天平秤',               category:'equipment',subtype:'instrument',basePrice:120,w:1,h:2,puritySystem:false,expiryDays:null, icon:'⚖️',tags:['tool','instrument','trade']},
    lockpick_set:        {name:'开锁工具套装',         category:'equipment',subtype:'tool',     basePrice:90,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🗝️',tags:['tool','lockpick','illegal']},
    knife:               {name:'战术刀',               category:'equipment',subtype:'weapon',   basePrice:70,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🔪',tags:['weapon','blade']},
    axe:                 {name:'斧头',                 category:'equipment',subtype:'weapon',   basePrice:95,  w:1,h:2,puritySystem:false,expiryDays:null, icon:'🪓',tags:['weapon','tool','heavy']},
    rope_10m:            {name:'绳子10m',              category:'equipment',subtype:'survival', basePrice:35,  w:1,h:2,puritySystem:false,expiryDays:null, icon:'🪢',tags:['tool','survival']},
    tarp:                {name:'防水布',               category:'equipment',subtype:'survival', basePrice:50,  w:1,h:2,puritySystem:false,expiryDays:null, icon:'🏕️',tags:['tool','survival','shelter']},
    flashlight:          {name:'手电筒',               category:'equipment',subtype:'lighting', basePrice:55,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🔦',tags:['tool','lighting']},
    gas_mask:            {name:'防毒面具',             category:'equipment',subtype:'protection',basePrice:180,w:1,h:2,puritySystem:false,expiryDays:null, icon:'😷',tags:['protection','hazmat']},
    hazmat_gloves:       {name:'防化手套',             category:'equipment',subtype:'protection',basePrice:45, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🧤',tags:['protection','hazmat']},
    shovel:              {name:'折叠铲',               category:'equipment',subtype:'tool',     basePrice:65,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'⛏️',tags:['tool','digging']},
    saw:                 {name:'手锯',                 category:'equipment',subtype:'tool',     basePrice:75,  w:1,h:2,puritySystem:false,expiryDays:null, icon:'🪚',tags:['tool','cutting']},
    /* ── 违禁/稀有 ── */
    fake_id:             {name:'伪造证件',             category:'illegal',  subtype:'document', basePrice:500, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🪪',tags:['illegal','document','rare'],contraband:true},
    signal_jammer:       {name:'信号干扰器',           category:'illegal',  subtype:'device',   basePrice:350, w:1,h:1,puritySystem:false,expiryDays:null, icon:'📡',tags:['illegal','tech','device'],contraband:true},
    ammo_9mm:            {name:'9mm弹药x30',           category:'illegal',  subtype:'ammo',     basePrice:120, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🔫',tags:['illegal','ammo','weapon'],contraband:true},
    ammo_762:            {name:'7.62mm弹药x20',        category:'illegal',  subtype:'ammo',     basePrice:200, w:1,h:2,puritySystem:false,expiryDays:null, icon:'🔫',tags:['illegal','ammo','weapon'],contraband:true},
    pistol:              {name:'手枪',                 category:'illegal',  subtype:'firearm',  basePrice:800, w:1,h:2,puritySystem:false,expiryDays:null, icon:'🔫',tags:['illegal','weapon','firearm'],contraband:true},
    stun_grenade:        {name:'闪光弹',               category:'illegal',  subtype:'explosive',basePrice:250, w:1,h:1,puritySystem:false,expiryDays:null, icon:'💥',tags:['illegal','explosive','weapon'],contraband:true},
    explosive:           {name:'炸药块',               category:'illegal',  subtype:'explosive',basePrice:600, w:1,h:1,puritySystem:false,expiryDays:null, icon:'💣',tags:['illegal','explosive','rare'],contraband:true},
    stolen_goods:        {name:'来历不明货物',         category:'illegal',  subtype:'unknown',  basePrice:150, w:1,h:1,puritySystem:false,expiryDays:null, icon:'📦',tags:['illegal','mystery'],contraband:true},
    black_market_info:   {name:'黑市情报纸条',         category:'illegal',  subtype:'document', basePrice:80,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'📝',tags:['illegal','document','info'],contraband:true},
    /* ── 灵霄宗门界：原料 ───────────────────────────────────────
     * 这一批是炼丹链的上游。刻意把原料压得很便宜、成品拉得很贵——
     * 差价就是生产系统的全部意义，也是玩家愿意花 ¤ 买机器、烧电、等天数的理由。
     * 失败率再把这笔差价削回来一部分，成品比原料值钱，除非炼废了。
     */
    herb_lingcao:        {name:'灵草',                 category:'material', subtype:'herb',    basePrice:18,  w:1,h:1,puritySystem:false,expiryDays:180, icon:'🌿',tags:['herb','xianxia','alchemy']},
    herb_huoyan:         {name:'火炎花',               category:'material', subtype:'herb',    basePrice:32,  w:1,h:1,puritySystem:false,expiryDays:180, icon:'🌺',tags:['herb','xianxia','alchemy','hot']},
    herb_lingzhi:        {name:'灵芝',                 category:'material', subtype:'herb',    basePrice:55,  w:1,h:1,puritySystem:false,expiryDays:365, icon:'🍄',tags:['herb','xianxia','alchemy','rare']},
    cinnabar_ore:        {name:'丹砂矿',               category:'material', subtype:'ore',     basePrice:25,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🟥',tags:['ore','xianxia','alchemy','mineral']},
    spirit_sand:         {name:'灵砂',                 category:'material', subtype:'ore',     basePrice:30,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'✨',tags:['ore','xianxia','alchemy','mineral']},
    spirit_ore:          {name:'灵矿原石',             category:'material', subtype:'ore',     basePrice:40,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'💠',tags:['ore','xianxia','mineral']},
    spirit_stone:        {name:'灵石',                 category:'material', subtype:'crystal', basePrice:150, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🔷',tags:['xianxia','crystal','currency']},
    beast_core:          {name:'妖兽内丹',             category:'material', subtype:'core',    basePrice:380, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🔮',tags:['xianxia','core','rare']},
    /* ── 灵霄宗门界：辅料 ── */
    spirit_essence:      {name:'灵液500ml',            category:'chemical', subtype:'essence', basePrice:110, w:1,h:1,puritySystem:true, expiryDays:null, icon:'🧫',tags:['liquid','xianxia','alchemy']},
    toxic_extract:       {name:'毒液提取液',           category:'chemical', subtype:'toxin',   basePrice:75,  w:1,h:1,puritySystem:true, expiryDays:null, icon:'☠️',tags:['liquid','xianxia','hazard']},
    cinnabar_ink:        {name:'朱砂墨',               category:'misc',     subtype:'ink',     basePrice:65,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🖌️',tags:['xianxia','craft','material']},
    talisman_paper:      {name:'符纸',                 category:'misc',     subtype:'paper',   basePrice:40,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'📜',tags:['xianxia','craft','paper']},
    recipe_scroll:       {name:'丹方残卷',             category:'misc',     subtype:'document',basePrice:140, w:1,h:1,puritySystem:false,expiryDays:null, icon:'📜',tags:['xianxia','document','recipe']},
    sect_token:          {name:'宗门令牌',             category:'misc',     subtype:'document',basePrice:200, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🎴',tags:['xianxia','document','credential']},
    /* ── 灵霄宗门界：成品丹药 ── */
    qi_pill:             {name:'回气丹',               category:'medicine', subtype:'pill',    basePrice:120, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🟠',tags:['medicine','xianxia','pill']},
    spirit_pill:         {name:'凝神丹',               category:'medicine', subtype:'pill',    basePrice:260, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🟣',tags:['medicine','xianxia','pill']},
    healing_pill:        {name:'疗伤丹',               category:'medicine', subtype:'pill',    basePrice:380, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🔴',tags:['medicine','xianxia','pill']},
    marrow_pill:         {name:'洗髓丹',               category:'medicine', subtype:'pill',    basePrice:1200,w:1,h:1,puritySystem:false,expiryDays:null, icon:'🟡',tags:['medicine','xianxia','pill','rare']},
    toxic_pill:          {name:'毒丹',                 category:'medicine', subtype:'pill',    basePrice:220, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🟢',tags:['medicine','xianxia','pill','hazard']},
    waste_pill:          {name:'废丹',                 category:'medicine', subtype:'pill',    basePrice:22,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'⚫',tags:['medicine','xianxia','junk']},
    jade_gourd:          {name:'玉葫芦',               category:'equipment',subtype:'xianxia', basePrice:160, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🏺',tags:['xianxia','tool','container']},
    formation_disc:      {name:'阵盘',                 category:'equipment',subtype:'xianxia', basePrice:300, w:1,h:2,puritySystem:false,expiryDays:null, icon:'🔯',tags:['xianxia','device']},
    /* ── 核爆废土：装配台成品与废料 ─────────────────────────────
     * 装配台把便宜零件拼成贵的整机；失败则烧成废件。
     */
    power_drill:         {name:'电动工具',             category:'equipment',subtype:'tool',    basePrice:240, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🔩',tags:['tool','power','craft']},
    radio_station:       {name:'自制电台',             category:'tech',     subtype:'radio',   basePrice:320, w:1,h:2,puritySystem:false,expiryDays:null, icon:'📻',tags:['tech','communication','craft']},
    burnt_board:         {name:'烧毁电路',             category:'tech',     subtype:'junk',    basePrice:12,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🔥',tags:['tech','junk']},
    slag:                {name:'炉渣',                 category:'misc',     subtype:'junk',    basePrice:6,   w:1,h:1,puritySystem:false,expiryDays:null, icon:'🪨',tags:['junk','metal']},

    /* ══ 扩展包 A · 宗门材料（喂给丹炉与符箓台） ══════════════ */
    spirit_wood:         {name:'灵木',                 category:'material', subtype:'wood',    basePrice:65,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🎋',tags:['material','xianxia','wood']},
    black_iron:          {name:'玄铁',                 category:'material', subtype:'ore',     basePrice:180, w:1,h:1,puritySystem:false,expiryDays:null, icon:'⬛',tags:['material','xianxia','ore','rare']},
    beast_bone:          {name:'妖兽骨',               category:'material', subtype:'bone',    basePrice:95,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🦴',tags:['material','xianxia','bone']},
    spirit_silk:         {name:'灵蚕丝',               category:'material', subtype:'cloth',   basePrice:140, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🧵',tags:['material','xianxia','cloth']},
    moon_dew:            {name:'月华露',               category:'material', subtype:'essence', basePrice:120, w:1,h:1,puritySystem:false,expiryDays:120,  icon:'💧',tags:['material','xianxia','essence','alchemy']},
    thunder_stone:       {name:'雷击石',               category:'material', subtype:'ore',     basePrice:210, w:1,h:1,puritySystem:false,expiryDays:null, icon:'⚡',tags:['material','xianxia','ore','hot']},

    /* ══ 扩展包 B · 废土稀有材料 ══════════════════════════════ */
    titanium_scrap:      {name:'钛合金边角料',         category:'material', subtype:'metal',   basePrice:85,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'⚙️',tags:['material','metal','alloy']},
    rare_earth:          {name:'稀土矿粉',             category:'material', subtype:'ore',     basePrice:130, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🪙',tags:['material','ore','rare']},
    rubber_sheet:        {name:'橡胶板',               category:'material', subtype:'rubber',  basePrice:28,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'⬜',tags:['material','rubber']},
    glass_pane:          {name:'玻璃板',               category:'material', subtype:'glass',   basePrice:22,  w:1,h:2,puritySystem:false,expiryDays:null, icon:'🪟',tags:['material','glass']},
    copper_wire_coil:    {name:'铜线圈',               category:'material', subtype:'metal',   basePrice:55,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🧲',tags:['material','metal','electric']},
    ceramic_plate:       {name:'陶瓷片',               category:'material', subtype:'ceramic', basePrice:38,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🍽️',tags:['material','ceramic']},

    /* ══ 扩展包 C · 高阶电子 ══════════════════════════════════ */
    microchip:           {name:'微处理器',             category:'tech',     subtype:'chip',    basePrice:260, w:1,h:1,puritySystem:false,expiryDays:null, icon:'💠',tags:['tech','chip','electronics']},
    antenna_array:       {name:'天线阵列',             category:'tech',     subtype:'antenna', basePrice:150, w:1,h:1,puritySystem:false,expiryDays:null, icon:'📡',tags:['tech','communication','radio']},
    servo_motor:         {name:'伺服电机',             category:'tech',     subtype:'motor',   basePrice:190, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🌀',tags:['tech','motor','mechanical']},
    power_cell:          {name:'高能电池组',           category:'tech',     subtype:'battery', basePrice:220, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🔋',tags:['tech','battery','power']},
    sensor_module:       {name:'传感器模块',           category:'tech',     subtype:'sensor',  basePrice:165, w:1,h:1,puritySystem:false,expiryDays:null, icon:'📶',tags:['tech','sensor','electronics']},
    display_panel:       {name:'显示面板',             category:'tech',     subtype:'display', basePrice:140, w:1,h:2,puritySystem:false,expiryDays:null, icon:'🖥️',tags:['tech','display','electronics']},
    relay_switch:        {name:'继电器组',             category:'tech',     subtype:'relay',   basePrice:75,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🔌',tags:['tech','relay','electric']},

    /* ══ 扩展包 D · 宗门丹药与医药 ════════════════════════════ */
    foundation_pill:     {name:'筑基丹',               category:'medicine', subtype:'pill',    basePrice:900, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🟣',tags:['medicine','xianxia','pill','rare']},
    detox_pill:          {name:'解毒丹',               category:'medicine', subtype:'pill',    basePrice:280, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🟢',tags:['medicine','xianxia','pill','antidote']},
    marrow_wash_pill:    {name:'淬体丹',               category:'medicine', subtype:'pill',    basePrice:600, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🔵',tags:['medicine','xianxia','pill','rare']},
    blood_pill:          {name:'补血丹',               category:'medicine', subtype:'pill',    basePrice:190, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🔴',tags:['medicine','xianxia','pill','healing']},
    antiserum:           {name:'抗毒血清',             category:'medicine', subtype:'injectable',basePrice:320,w:1,h:1,puritySystem:false,expiryDays:180, icon:'💉',tags:['medicine','injectable','antidote']},
    /* 缺陷 D64：这里原来又定义了一次 painkiller 和 stimulant ——
     *
     * JS 对象字面量里同名 key **后者覆盖前者**，
     * 于是上面那两条被整个吃掉了。
     *
     * 丢掉的不只是名字和价钱，还有**标签**：
     *   stimulant 的 tags 原本含 'illegal'，被覆盖后就没有了 ——
     *   于是「管制兴奋剂」不再是违禁品，
     *   执法人员照收不误，黑市商人也不给它抬价。
     *   这条后果一直没人发现，因为覆盖是**静默**的。
     *
     * 修法：把两边的标签**合并**到**本体那一条**里，
     * 而不是再加两个新 key ——
     * 加新 key 会多出两个物品（美术、获取渠道、文档都得跟着补），
     * 而这里本来就是同一个东西的两种写法。
     *
     *   painkiller：本体是「止痛药x20片 / drug」，
     *              扩展包是「强效止痛片 / pill」——
     *              两边都不违禁，取扩展包那版（更贴合扩展包的修仙调性）。
     *   stimulant：本体是「兴奋剂针管制 / controlled / **illegal**」，
     *              扩展包是「兴奋剂 / injectable」——
     *              **保留 illegal**，再把扩展包的标签并进来。
     *              「管制」这两个字必须在标签里，
     *              否则它就跟一支普通兴奋剂没区别了。
     *
     * 合并后的定义**留在本体段**，不搬到这里 ——
     * 目录的键顺序会决定物品在列表里的排序，
     * 搬过来会让它俩在药品类里的次序整个变掉
     * （实测会连带弄坏「指定规格」按件计价的回归）。 */

    /* ══ 扩展包 E · 装备与法器 ════════════════════════════════ */
    spirit_sword:        {name:'灵剑',                 category:'equipment',subtype:'weapon',  basePrice:1100,w:1,h:2,puritySystem:false,expiryDays:null, icon:'🗡️',tags:['equipment','weapon','xianxia','rare']},
    talisman_robe:       {name:'符纹道袍',             category:'equipment',subtype:'armor',   basePrice:680, w:1,h:2,puritySystem:false,expiryDays:null, icon:'🥋',tags:['equipment','armor','xianxia']},
    storage_ring:        {name:'储物戒',               category:'equipment',subtype:'accessory',basePrice:1500,w:1,h:1,puritySystem:false,expiryDays:null, icon:'💍',tags:['equipment','accessory','xianxia','rare']},
    spirit_lantern:      {name:'引魂灯',               category:'equipment',subtype:'tool',    basePrice:420, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🏮',tags:['equipment','tool','xianxia']},
    hazmat_suit:         {name:'全套防化服',           category:'equipment',subtype:'armor',   basePrice:520, w:1,h:2,puritySystem:false,expiryDays:null, icon:'🥼',tags:['equipment','armor','survival']},
    welding_mask:        {name:'焊接面罩',             category:'equipment',subtype:'tool',    basePrice:95,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🪖',tags:['equipment','tool','repair']},
    toolbox:             {name:'工具箱',               category:'equipment',subtype:'tool',    basePrice:180, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🧰',tags:['equipment','tool','repair']},
    night_vision:        {name:'夜视仪',               category:'equipment',subtype:'gadget',  basePrice:460, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🌙',tags:['equipment','gadget','optics']},
    climbing_gear:       {name:'攀爬索具',             category:'equipment',subtype:'tool',    basePrice:130, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🪜',tags:['equipment','tool','survival']},

    /* ══ 扩展包 F · 宗门灵食与废土干粮 ════════════════════════ */
    spirit_rice:         {name:'灵米1kg',              category:'food',     subtype:'grain',   basePrice:75,  w:1,h:1,puritySystem:false,expiryDays:365,  icon:'🍚',tags:['food','xianxia','grain']},
    spirit_tea:          {name:'灵茶50g',              category:'food',     subtype:'drink',   basePrice:110, w:1,h:1,puritySystem:false,expiryDays:540,  icon:'🍵',tags:['food','xianxia','drink','luxury']},
    dried_meat:          {name:'风干兽肉',             category:'food',     subtype:'meat',    basePrice:90,  w:1,h:1,puritySystem:false,expiryDays:400,  icon:'🥓',tags:['food','xianxia','meat']},
    compressed_ration:   {name:'压缩口粮',             category:'food',     subtype:'ration',  basePrice:35,  w:1,h:1,puritySystem:false,expiryDays:1800, icon:'🍫',tags:['food','ration','survival']},
    pickled_veg:         {name:'腌菜罐',               category:'food',     subtype:'preserve',basePrice:18,  w:1,h:1,puritySystem:false,expiryDays:900,  icon:'🫙',tags:['food','preserve']},

    /* ══ 扩展包 G · 化学品完整链 ══════════════════════════════ */
    hydrochloric_acid:   {name:'盐酸1L',               category:'chemical', subtype:'acid',    basePrice:42,  w:1,h:1,puritySystem:true, expiryDays:null, icon:'🧪',tags:['chemical','acid','industrial']},
    lye_solution:        {name:'烧碱溶液1L',           category:'chemical', subtype:'base',    basePrice:38,  w:1,h:1,puritySystem:true, expiryDays:null, icon:'🧼',tags:['chemical','base','industrial']},
    acetone:             {name:'丙酮500ml',            category:'chemical', subtype:'solvent', basePrice:48,  w:1,h:1,puritySystem:true, expiryDays:null, icon:'💨',tags:['chemical','solvent','industrial']},
    hydrogen_peroxide:   {name:'双氧水500ml',          category:'chemical', subtype:'oxidizer',basePrice:36,  w:1,h:1,puritySystem:true, expiryDays:365,  icon:'🫧',tags:['chemical','oxidizer','medical']},
    ammonia:             {name:'氨水1L',               category:'chemical', subtype:'base',    basePrice:40,  w:1,h:1,puritySystem:true, expiryDays:null, icon:'🧴',tags:['chemical','base','industrial']},
    resin_glue:          {name:'合成树脂胶',           category:'chemical', subtype:'adhesive',basePrice:58,  w:1,h:1,puritySystem:false,expiryDays:720,  icon:'🩹',tags:['chemical','adhesive','craft']},

    /* ══ 扩展包 H · 杂项与凭证 ════════════════════════════════ */
    sect_pass:           {name:'宗门通行令',           category:'misc',     subtype:'token',   basePrice:280, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🎫',tags:['misc','xianxia','token','document']},
    beast_tamer_permit:  {name:'御兽许可',             category:'misc',     subtype:'document',basePrice:340, w:1,h:1,puritySystem:false,expiryDays:null, icon:'📜',tags:['misc','xianxia','document','rare']},
    ancient_coin:        {name:'古币',                 category:'misc',     subtype:'currency',basePrice:200, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🪙',tags:['misc','currency','collectible']},
    star_chart:          {name:'星图残卷',             category:'misc',     subtype:'document',basePrice:180, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🌌',tags:['misc','document','navigation']},
    blueprint:           {name:'机械图纸',             category:'misc',     subtype:'document',basePrice:260, w:1,h:1,puritySystem:false,expiryDays:null, icon:'📐',tags:['misc','document','craft','recipe']},

    /* ── 杂项 ── */
    junk_metal:          {name:'废铁500g',             category:'misc',     subtype:'junk',     basePrice:4,   w:1,h:1,puritySystem:false,expiryDays:null, icon:'🗑️',tags:['junk','metal']},
    junk_plastic:        {name:'废塑料',               category:'misc',     subtype:'junk',     basePrice:3,   w:1,h:1,puritySystem:false,expiryDays:null, icon:'🗑️',tags:['junk','plastic']},
    junk_cloth:          {name:'破布',                 category:'misc',     subtype:'junk',     basePrice:5,   w:1,h:1,puritySystem:false,expiryDays:null, icon:'🧣',tags:['junk','cloth']},
    empty_bottle:        {name:'空瓶',                 category:'misc',     subtype:'container',basePrice:2,   w:1,h:1,puritySystem:false,expiryDays:null, icon:'🍾',tags:['container','junk']},
    empty_can:           {name:'空罐头',               category:'misc',     subtype:'container',basePrice:1,   w:1,h:1,puritySystem:false,expiryDays:null, icon:'🥫',tags:['container','junk']},
    map_fragment:        {name:'地图碎片',             category:'misc',     subtype:'document', basePrice:60,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🗺️',tags:['document','rare','navigation']},
    recipe_card:         {name:'配方卡',               category:'misc',     subtype:'document', basePrice:100, w:1,h:1,puritySystem:false,expiryDays:null, icon:'📋',tags:['document','craft','recipe']},
    filter_cartridge:    {name:'净水滤芯',             category:'misc',     subtype:'filter',   basePrice:65,  w:1,h:1,puritySystem:false,expiryDays:365,  icon:'🔵',tags:['filter','survival','water']},
    seed_wheat:          {name:'小麦种子50g',          category:'misc',     subtype:'seed',     basePrice:20,  w:1,h:1,puritySystem:false,expiryDays:365,  icon:'🌾',tags:['seed','farming']},
    seed_potato:         {name:'土豆种块200g',         category:'misc',     subtype:'seed',     basePrice:15,  w:1,h:1,puritySystem:false,expiryDays:60,   icon:'🥔',tags:['seed','farming']},
    seed_herb:           {name:'药草种子',             category:'misc',     subtype:'seed',     basePrice:30,  w:1,h:1,puritySystem:false,expiryDays:365,  icon:'🌿',tags:['seed','farming','medicine']},
    soil_bag:            {name:'培养土2kg',            category:'misc',     subtype:'farming',  basePrice:25,  w:1,h:2,puritySystem:false,expiryDays:null, icon:'🌱',tags:['farming','soil']},
    charcoal_bag:        {name:'木炭1kg',              category:'misc',     subtype:'fuel',     basePrice:18,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'⬛',tags:['fuel','craft']},
    candle_pack:         {name:'蜡烛x10',              category:'misc',     subtype:'lighting', basePrice:20,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🕯️',tags:['lighting','survival']},
    matches:             {name:'火柴盒',               category:'misc',     subtype:'fire',     basePrice:8,   w:1,h:1,puritySystem:false,expiryDays:null, icon:'🔥',tags:['fire','survival']},
    duct_tape:           {name:'胶带5m',               category:'misc',     subtype:'repair',   basePrice:22,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🖇️',tags:['repair','craft']},
    plastic_bag:         {name:'塑料袋x50',            category:'misc',     subtype:'container',basePrice:10,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'🛍️',tags:['container','misc']},
    notebook:            {name:'笔记本',               category:'misc',     subtype:'document', basePrice:15,  w:1,h:1,puritySystem:false,expiryDays:null, icon:'📓',tags:['document','misc']},
    compass:             {name:'指南针',               category:'misc',     subtype:'instrument',basePrice:40, w:1,h:1,puritySystem:false,expiryDays:null, icon:'🧭',tags:['instrument','navigation','survival']}
  };

  /* ─── 违禁品判定（缺陷 D66）─────────────────────────────────────
   *
   * 违禁品在游戏里**必须只有一个定义**。
   *
   * 以前这个定义被抄成了四份：
   *   core.createItem       （写死）
   *   shop._isContrabandItem（写死）
   *   npc._isContraband      （写死）
   *   shop 的报价单          （写死）
   * 而 D65 又给拍卖箱子造了**第五份**，而且是最窄的一份：
   *   crate.contraband = categories 里有没有 illegal 品类
   *
   * 五份判据宽度不同，就会出现「柜台拒收、拍卖照收」这种自相矛盾。
   * D66 就是把它们收到一处。
   *
   * 判据本体（三选一，任何一条命中即算违禁）：
   *   1. 目录里标了 contraband:true
   *   2. 标签里含 'illegal'      ← 管制药品、开锁工具走这条
   *   3. 品类是 'illegal'
   *
   * 第 2 条最容易被漏：lockpick_set（category=equipment）
   * 和 morphine（category=medicine）的违禁**只写在标签上**。
   * 只按品类判的箱子会说「这箱里没有违禁品」，
   * 而游戏自己认它是违禁品 —— 于是玩家付了钱才发现拿回一件 ⚡。
   *
   * 现在这个判据只有一份，其它地方全部来问它。
   *
   * 接受三种入参：
   *   · 物品实例   {category, tags, contraband}
   *   · 目录条目   {category, tags, contraband}
   *   · 字符串     skuId
   */
  function isContraband(thing){
    if(!thing) return false;
    /* 字符串 = skuId */
    if(typeof thing === 'string'){
      var def = ITEM_CATALOG[thing];
      if(!def) return false;
      return isContraband(def);
    }
    if(thing.contraband === true) return true;
    if(thing.category === 'illegal') return true;
    return Array.isArray(thing.tags) && thing.tags.indexOf('illegal') !== -1;
  }

  /* ─── 物品模型 ─────────────────────────────────────────────────── */
  // createItem(skuId, overrides) → item instance
  function createItem(skuId, overrides){
    var sku=ITEM_CATALOG[skuId];
    if(!sku)throw new Error('Unknown SKU: '+skuId);
    overrides=overrides||{};
    var quality=overrides.quality||3;
    var genuine=overrides.genuine!==false;
    var origin=overrides.origin||'unknown';
    var expiry=overrides.expiry!=null?overrides.expiry:sku.expiryDays;
    var agedDays=overrides.agedDays!=null?overrides.agedDays:(sku.agedDays!=null?sku.agedDays:undefined);
    /* 缺陷 D41：真伪不再是一个「玩家免费看得见」的字段。
     *
     * 以前 `genuine` 直接送到界面上：网格画 ⚠、详情面板写「仿品」、
     * 商旅的货标「来路可疑」。于是**鉴定这件事根本不存在** ——
     * 玩家只要长眼睛，就能百分百看出真假，
     * 而 evaluateTrade / fakePenalty / playerSkill.identify 整套
     * （升技能、假货压价、假货反馈）全是死代码。
     *
     * 现在真伪是**需要玩家动手查**的：
     *   · appraised:false → 界面上不显示任何真伪标记
     *   · 玩家花一次「鉴定」动作，才把结论写进 item.appraisal
     *   · item.appraisal = {verdict, confidence, method}
     *
     * appraised 缺省为 false（未鉴定的货就是看不出真假）。
     * 玩家自己进货源、订单、派遣这些**确定是真货**的渠道，
     * 那边直接标成已鉴定 —— 便宜货也没必要查一遍。
     */
    var appraised = overrides.appraised === true;
    var item={
      id: _uid(),
      skuId: skuId,
      name: sku.name,
      category: sku.category,
      subtype: sku.subtype,
      w: sku.w,
      h: sku.h,
      rotated: false,
      quality: quality,
      genuine: genuine,
      /* 缺陷 D41：真伪要鉴过才知道。appraisal 存鉴定结论。 */
      appraised: appraised,
      appraisal: overrides.appraisal || null,
      expiry: expiry,
      origin: origin,
      basePrice: sku.basePrice,
      puritySystem: sku.puritySystem||false,
      icon: sku.icon||'📦',
      tags: sku.tags||[],
      brand: overrides.brand || sku.brand || null,
      /* 缺陷 D32：supplier 与 notes 以前是**两个纯装饰的字段**。
       *
       * supplier：目录里没有任何一条 sku 定义了 supplier，
       *   于是它恒为 null —— 即使写了这个字段，也没有任何货会带上它。
       *   现在它真的被填上：谁供的货，就记谁。
       *   订购的货记人脉名字，上门兜售的货记商旅名字。
       *
       * notes：以前恒为 ''，而 CSS 里那一整套 .wl-detail__notes 样式
       *   （.wl-detail__notes / __notes-label / __notes-body）
       *   是**为它写的，却从来没被渲染过**。
       *   现在备注真的会写、也会显示：
       *   · 假货鉴定出结果时，鉴定结论写进备注（缺陷 D42）
       *   · 失窃/过期这类经历写进备注
       */
      supplier: overrides.supplier || sku.supplier || null,
      notes: overrides.notes || ''
    };
    /* 缺陷 D63：违禁品标记必须**下发给物品实例**。
     *
     * 目录里有 9 条 sku 标了 `contraband:true`（伪造证件、手枪、炸药块……），
     * 但 createItem 从来不把这个字段拷到 item 上 ——
     * 于是物品实例里 `contraband` 恒为 undefined，
     * _isContraband 的第一条判据（item.contraband === true）永远不命中。
     *
     * 后果不止是「少一个字段」：
     *   · 界面上违禁品跟普通货长得一模一样（没有闪烁、没有警示标签）
     *   · 玩家看不出「这箱货执法人员会拒收、黑市商人会加价」
     *   · ITEM_TYPES.contraband.blink 是死字段，四个 keyframes 三个从没被引用
     *
     * 现在这条判据活了：
     *   目录标的 → 物品带标记；
     *   标签里含 'illegal' 但目录没标的（管制药品、开锁工具）
     *   → 也算违禁（那条判据本来就管这个，只是以前只在 npc 侧生效、界面侧不知道）。
     */
    item.contraband = isContraband(item);
    if(sku.puritySystem){
      item.purity=overrides.purity||3;
    }    if(agedDays!==undefined){
      item.agedDays=agedDays;
    }
    return item;
  }

  function _uid(){
    return Math.random().toString(36).slice(2,10)+Date.now().toString(36);
  }

  /* ─── 格子仓库 ─────────────────────────────────────────────────── */
  function createGrid(cols,rows){
    return {
      cols: cols,
      rows: rows,
      cells: _blankCells(cols,rows),
      items: {}
    };
  }

  function _blankCells(cols,rows){
    var a=[];
    for(var i=0;i<cols*rows;i++)a.push(null);
    return a;
  }

  function _cellIdx(grid,x,y){return y*grid.cols+x;}

  function _itemDims(item){
    if(!item)return{w:1,h:1};
    return item.rotated?{w:item.h,h:item.w}:{w:item.w,h:item.h};
  }

  function canPlace(grid,item,x,y){
    if(!grid||!item)return false;
    var d=_itemDims(item);
    if(x<0||y<0||x+d.w>grid.cols||y+d.h>grid.rows)return false;
    for(var dy=0;dy<d.h;dy++){
      for(var dx=0;dx<d.w;dx++){
        if(grid.cells[_cellIdx(grid,x+dx,y+dy)]!==null)return false;
      }
    }
    return true;
  }

  /* 清掉某件货占着的**所有**格位。
   *
   * 缺陷 D12：以前 remove() 只清 grid.items[id] 记录的那个坐标
   * （d.w × d.h 那几格）。但如果同一件货被 place 过两次
   * （仓储扩容时按 cells 收集导致），第一份占的格子就成了僵尸格：
   * 它们挡着 canPlace，却永远清不掉 —— 仓库越用越堵。
   * 所以这里扫全表按 id 清，不看坐标。 */
  function _clearCellsOf(grid,itemId){
    for(var i=0;i<grid.cells.length;i++){
      if(grid.cells[i]===itemId)grid.cells[i]=null;
    }
  }

  function place(grid,item,x,y){
    // 同一件货重复摆放前，先把它原来的占位清干净，
    // 否则旧位置会留下清不掉的僵尸格（缺陷 D12）。
    // 先腾地方再判能不能放：新位置可能和旧位置重叠，
    // 不腾开的话 canPlace 会误判成「放不下」。
    // 放不下就把旧位置原样装回去，不能凭空弄丢这件货。
    var prev = grid.items[item.id];
    if(prev){
      _clearCellsOf(grid,item.id);
      delete grid.items[item.id];
    }
    if(!canPlace(grid,item,x,y)){
      if(prev){
        grid.items[item.id]=prev;
        var pd=_itemDims(item), px=prev.x, py=prev.y;
        for(var pdy=0;pdy<pd.h;pdy++)
          for(var pdx=0;pdx<pd.w;pdx++)
            grid.cells[_cellIdx(grid,px+pdx,py+pdy)]=item.id;
      }
      return false;
    }
    var d=_itemDims(item);
    for(var dy=0;dy<d.h;dy++)
      for(var dx=0;dx<d.w;dx++)
        grid.cells[_cellIdx(grid,x+dx,y+dy)]=item.id;
    grid.items[item.id]={item:item,x:x,y:y};
    return true;
  }

  function remove(grid,itemId){
    var entry=grid.items[itemId];
    // 即使 items 里已经没有记录，也要把残留的占位清掉，
    // 否则那几格会被永久占用（僵尸格，缺陷 D12）。
    _clearCellsOf(grid,itemId);
    if(!entry)return null;
    var item=entry.item;
    delete grid.items[itemId];
    return item;
  }

  function getAt(grid,x,y){
    if(x<0||y<0||x>=grid.cols||y>=grid.rows)return null;
    var id=grid.cells[_cellIdx(grid,x,y)];
    if(!id)return null;
    return grid.items[id]?grid.items[id].item:null;
  }

  function rotate(item){
    item.rotated=!item.rotated;
    return item;
  }

  // 找出能放下 item 的最近空格：以 (preferX,preferY) 为起点向四周螺旋搜索。
  // 拖动/旋转时目标格常被占死，没有这个函数就只能原地弹回。
  function findFreeSpot(grid,item,preferX,preferY){
    if(!grid||!item)return null;
    var px = preferX==null?0:preferX;
    var py = preferY==null?0:preferY;
    var maxR = Math.max(grid.cols,grid.rows);
    for(var r=0;r<=maxR;r++){
      for(var dy=-r;dy<=r;dy++){
        for(var dx=-r;dx<=r;dx++){
          // 只走这一圈的边界
          if(Math.max(Math.abs(dx),Math.abs(dy))!==r)continue;
          var x=px+dx, y=py+dy;
          if(x<0||y<0||x>=grid.cols||y>=grid.rows)continue;
          if(canPlace(grid,item,x,y))return {x:x,y:y};
        }
      }
    }
    return null;
  }

  /* ─── 市场行情 ─────────────────────────────────────────────────── */
  function categoryName(key){return CATEGORY_NAMES[key]||key;}

  function createMarketState(){
    return {
      day: 0,
      coefficients:{
        water:       1.0,
        alcohol:     1.0,
        tobacco:     1.0,
        chemical:    1.0,
        food:        1.0,
        material:    1.0,
        tech:        1.0,
        medicine:    1.0,
        equipment:   1.0,
        illegal:     1.0,
        misc:        1.0
      },
      stockout:{
        water:       0,
        alcohol:     0,
        tobacco:     0,
        chemical:    0,
        food:        0,
        material:    0,
        tech:        0,
        medicine:    0,
        equipment:   0,
        illegal:     0,
        misc:        0
      },
      // 断供开始前的基线系数，到期时精确还原。
      // 缺了这一份，断供恢复之后品类会永久停在 2.7。
      stockoutBaselines: {},
      // 每个品类的基线系数（没有冲击/断供时它自己的系数）。
      // 冲击的 delta 是叠加在它上面的，到期后精确还原回它。
      baselines: {},
      pendingShocks: [],
      /* 缺陷 D57：**已排期、尚未兑现**的行情事件。
       *
       * 以前「情报」只是八条写死的文案 —— 玩家付了钱，
       * 拿到的却是几句 flavor，而这些 flavor 说的事一件都不会发生。
       *
       * 现在情报是**结构化**的：买下情报就等于在行情里排了一条
       * 真的会兑现的事件（就是这张表里的一条），文案由它的数据生成，
       * 所以「情报说什么」与「行情发生什么」不可能对不上。
       *
       * 字段：
       *   id       唯一标识
       *   category 受影响的品类
       *   delta    系数增量（正=涨，负=跌）
       *   duration 持续天数（到期精确回到基线）
       *   delay    还要几次结算才兑现（0 = 下一次结算就兑现）
       *   revealed 玩家是否已经买下这条情报（没买过就不许在界面上看见） */
      forecasts: []
    };
  }

  /* 排期一条行情事件（缺陷 D57）。
   *
   * 这条 forecast 会在 delay 次结算后转成一条真正的行情冲击，
   * 系数真的动，到期精确回到基线 —— 和随机行情事件走同一条路。
   *
   * 语义要点：**delay 是「兑现前的结算次数」**。
   *   delay=0 → 下一次结算就兑现（= 明天）
   *   delay=2 → 两次结算后兑现（= 两天后）
   * 这样情报文案里写的「N 天后」与实际兑现时刻**逐字对应**。
   *
   * 注意：只有**买下**情报才会排期。
   * 情报贩子每天可能来一个，但玩家不掏钱就不会有任何行情被排上 ——
   * 否则每天白送一条冲击，行情引擎会被情报淹掉，
   * 「400 天不漂移」那条不变式当场就破了。 */
  function scheduleForecast(state, spec){
    var market = state && state.market;
    if(!market) return null;
    if(!Array.isArray(market.forecasts)) market.forecasts=[];
    var cat = spec && spec.category;
    if(!cat || !market.coefficients || market.coefficients[cat]===undefined) return null;
    var delta = Number(spec.delta);
    if(!isFinite(delta) || delta===0) return null;
    var forecast = {
      id:       spec.id || ('fc_' + _uid()),
      category: cat,
      delta:    delta,
      duration: Math.max(1, Math.round(Number(spec.duration) || 1)),
      delay:    Math.max(0, Math.round(Number(spec.delay) || 0)),
      revealed: spec.revealed === true
    };
    market.forecasts.push(forecast);
    return forecast;
  }

  /* computePrice
   * puritySystem items: basePrice * purityMult * marketCoeff * genuineMult
   * alcohol with agedDays: applies aging bonus *(1+agedDays*0.01) capped at *3
   * standard items: basePrice * qualityMult * marketCoeff * genuineMult
   * branded items (defect D19): multiply by the brand premium
   *
   * 缺陷 D50：两条分支**都必须**乘 genuineMult。
   *
   * 以前纯度分支（puritySystem）里没有这一项，于是
   * **所有带纯度体系的货，仿品和真货一个价** ——
   * 30 个 sku 全部中招：water / alcohol / chemical 三个大类的每一件。
   * 非纯度分支却老老实实打了 0.35 折。
   *
   * 这不是「某条规则的例外」，这是**同一个规则写漏了半边**：
   * 「仿品只值 0.35 倍」是全局一条约定，
   * 而 30 个 sku 因为多了个 puritySystem 字段就被漏在约定之外。
   *
   * 后果不只是「估值不准」：
   *   · 柜台估值、仓库估值、拍卖封顶都拿它当底数；
   *   · 一件假水、一口假酒在系统眼里和真货等价 ——
   *     玩家买到假水，亏的是他自己的判断；
   *   · 更糟的是它把「纯度体系」和「真伪」两件事搅在了一起：
   *     纯度是这条支线的**第二个**乘数，漏掉真伪乘数
   *     等于说「带纯度的货不参与真伪定价」。
   *
   * 修法：把 genuineMult 提到两条分支共用的位置。
   * 口径不变（仿品 0.35 倍），只是补齐到纯度分支。 */
  function computePrice(market,item){
    var coeff=market.coefficients[item.category]||1.0;
    /* 缺陷 D19：品牌溢价在这里生效。
     * 无品牌、或品牌不在倍率表里 → 倍率 1.0，行为与修复前完全一致。
     * 品牌货因此在**所有**估值口径下一致地更值钱：
     * 仓库估值、柜台议价底价、夜间失窃挑选、拍卖配货比较、界面参考价。 */
    var brandMult=brandMultiplier(item);
    /* 缺陷 D50：真伪乘数对两条分支一视同仁。
     * 放在分支之前，两条路径就不可能再走散。 */
    var genuineMult=item.genuine?1.0:0.35;
    if(item.puritySystem){
      var purity=item.purity!=null?item.purity:3;
      var purityMult=PURITY_MULT[purity]||1.0;
      var base=item.basePrice*purityMult*coeff*brandMult*genuineMult;
      var ageMult=agingMultiplier(item).mult;
      if(ageMult>1)base=base*ageMult;
      return Math.round(base);
    }
    var qualityMult=QUALITY_MULT[item.quality]||1.0;
    return Math.round(item.basePrice*qualityMult*coeff*genuineMult*brandMult);
  }

  /* 缺陷 D85：酒会越放越值钱 —— 这条规则以前**只活在 computePrice 里**。
   *
   * 以前 computePrice 里直接写：
   *     var ageMult=Math.min(3, 1+item.agedDays*0.01);
   *
   * 界面上只有一行「陈年天数：N 天」——
   * 玩家知道酒放了 40 天，却不知道这 40 天让它**贵了 40%**，
   * 也不知道涨到哪儿为止（×3 封顶，200 天到顶）。
   *
   * 于是「这瓶酒再放二十天值不值」这个决策根本没法回答。
   *
   * 现在把这条规则提成一个**纯函数**并导出：
   *   · computePrice 用它算 —— 口径只有这一处；
   *   · 界面用它显示 —— 界面不许自己重写一遍公式；
   *   · 测试用它断言 —— 期望值只有一个来源（D5 的教训）。
   *
   * 返回值是给界面看的完整口径：
   *   {mult, days, rate, cap, capped, daysToCap}
   *   mult       当前倍率（1.0 = 没陈）
   *   days       已陈天数
   *   rate       每天涨百分之几（0.01）
   *   cap        封顶倍率（3.0）
   *   capped     是否已经到顶
   *   daysToCap  还差几天到顶（已经到顶则为 0）
   *
   * 【PRNG 契约】这是纯查表算术，不抽随机数。 */
  var AGING_RATE=0.01;      /* 每天 +1% */
  var AGING_CAP=3.0;        /* 封顶 ×3 */
  var AGING_CAP_DAYS=200;   /* 200 天到顶（(3-1)/0.01） */

  function agingMultiplier(item){
    if(!item)return {mult:1,days:0,rate:AGING_RATE,cap:AGING_CAP,capped:false,daysToCap:AGING_CAP_DAYS};
    var days=(typeof item.agedDays==='number'&&isFinite(item.agedDays))?Math.max(0,Math.round(item.agedDays)):0;
    var mult=Math.min(AGING_CAP,1+days*AGING_RATE);
    var capped=days*AGING_RATE>=AGING_CAP-1;
    return {
      mult: mult,
      days: days,
      rate: AGING_RATE,
      cap: AGING_CAP,
      capped: capped,
      daysToCap: capped?0:Math.ceil((AGING_CAP-1- days*AGING_RATE)/AGING_RATE)
    };
  }

  /* 品牌倍率查询。单独一个函数，是为了让 computePrice 保持线性，
   * 也让「这个品牌值多少钱」能被单独测。 */
  function brandMultiplier(item){
    if(!item)return BRAND_MULT_DEFAULT;
    var b=item.brand;
    if(!b||typeof b!=='string')return BRAND_MULT_DEFAULT;
    var m=BRAND_MULT[b];
    if(typeof m!=='number'||!isFinite(m)||m<=0)return BRAND_MULT_DEFAULT;
    return m;
  }

  /* ─── 派遣系统 ─────────────────────────────────────────────────── */
  /* 缺陷 D58：派遣要**带着委托人的标签**走。
   *
   * 以前派遣出去的 NPC 是**匿名**的 —— 队伍里只有名字和目的地，
   * 他身上那 4~7 个标签（高体力/武装/可靠/擅长野外搜索…）全丢了。
   * 于是「派遣」这条玩法线完全不看人：
   * 派谁来都一样，派一个「擅长野外搜索」的去捡的货
   * 和派一个「不可靠」的去捡的货一模一样。
   *
   * 现在 tags 跟着队伍走，一路带到战利品生成那一层。 */
  function createDispatch(npcId,npcName,destination,days,tags){
    var defaultDays={suburb:1,midrange:3,deepzone:7};
    var d=days||defaultDays[destination]||1;
    return {
      id: _uid(),
      npcId: npcId,
      npcName: npcName||'NPC',
      destination: destination||'suburb',
      daysRemaining: d,
      totalDays: d,
      /* 缺陷 D58：委托人的标签随队走。 */
      tags: Array.isArray(tags) ? tags.slice() : [],
      status: 'out'
    };
  }

  /* ── 派遣战利品表 ──────────────────────────────────────────────────
   *
   * 稀有货必须用**数据**声明，不能在生成函数里写 `destination==='xxx'` 的分支。
   *
   * 以前只有 midrange 和 deepzone 有稀有过滤（写死在 _generateDispatchLoot 里），
   * sect_ruins 就没有 —— 而它的 20 个 SKU 单价均值 ¤383、品质 3–5，
   * 于是「一把 ¤1500 的储物戒」有 35% 的概率出现在**每一个槽位**上。
   * 实测下来宗门遗迹的日均净期望是 ¤137，是深入禁区（¤58）的 2.36 倍：
   * 一个 5 天的「中途档」完胜 7 天的「最远档」，换界根本不是取舍，是纯赚。
   *
   * 现在稀有清单写在表里（rare:{chance, skus}），
   * 生成函数只读数据、不认档位名 —— 以后加档位不会再漏。
   */
  var _DISPATCH_LOOT={
    suburb:{
      skus:['water_bottle_500','water_cup','junk_metal','junk_plastic','junk_cloth','canned_beans','canned_fish','empty_bottle','matches','candle_pack'],
      count:[1,3],qualityRange:[1,3]
    },
    midrange:{
      // 罕见补给：antibiotic / voltage_meter / circuit_board。
      // 它们必须**同时**列在 skus 里 —— 稀有清单是这个档位自己的货，
      // 不是从别处借来的。以前它们只出现在生成函数的硬编码过滤里，
      // 战利品表的 skus 里根本没有，于是「这个档位可能捡到什么」这件事
      // 有两个互相矛盾的答案。
      skus:['water_bottle_500','water_bottle_2l','canned_meat','canned_stew','iron_ingot_1kg','copper_pipe_30','battery_aa','bandage_roll','painkiller','multitool','screw_bag','salt_bag','hardtack','antibiotic','voltage_meter','circuit_board'],
      count:[1,4],qualityRange:[2,4],
      // 罕见补给：三成概率出现在槽位上，其余时候这趟就带不回来。
      rare:{chance:0.3,skus:['antibiotic','voltage_meter','circuit_board']}
    },
    deepzone:{
      // signal_jammer 是唯一没法靠商旅带上门的货（¤350 超过访客带货上限），
      // 所以它的入口只能在这里：一台被遗弃在禁区里的干扰器。
      // 96 的补给费加 7 天往返，换来它也不算白送。
      skus:['water_distilled_500','canned_meat','iron_ingot_5kg','circuit_board','antibiotic','surgical_kit','first_aid_kit','voltage_meter','radio_module','fuel_jerrycan_5l','geiger','antidote','ammo_9mm','stolen_goods','recipe_card','map_fragment','signal_jammer','ammo_762','stun_grenade','hazmat_suit','night_vision','toolbox'],
      count:[2,5],qualityRange:[2,5],
      // 禁区黑货：两成概率。前一版写的是 0.2，这里保持。
      rare:{chance:0.2,skus:['ammo_9mm','stolen_goods','antidote','surgical_kit']}
    },
    sect_ruins:{
      // 宗门界的派遣目的地。高阶法器与丹材单价高（¤420–1500），
      // 商旅带货上限（900）收不下，只能靠进遗迹去捡。
      // 也正因为难拿，它们才撑得起宗门线的高端交易。
      //
      // 稀有门槛（这一轮修的）：
      // 这个档位以前**根本没有稀有门槛** ——
      // midrange 和 deepzone 有（写死在生成函数里），sect_ruins 没有，
      // 而它的 SKU 单价均值 ¤383、品质 3–5，
      // 「一把 ¤1500 的储物戒」于是有 35% 的概率出现在每个槽位上。
      // 实测宗门遗迹日均净期望 ¤137，是深入禁区（¤58）的 2.36 倍：
      // 一个 5 天的「中途档」完胜 7 天的「最远档」，
      // 于是换界根本不是取舍 —— 换到宗门界就是纯赚两倍多。
      //
      // 修法分两步：
      //   1. 把真正贵的（储物戒 / 灵剑 / 符纹道袍 / 筑基丹 / 引魂灯 / 御兽许可）
      //      划进 rare 池 —— 它们本来就不该是「日常捡到」的东西；
      //      同时它们必须**也**列在 skus 里 —— rare 清单是这个档位自己的货。
      //   2. rare.chance=0.10 —— 高价值对应高方差，
      //      十趟里大概一趟撞上法器，其余是普通丹材。
      // 现在宗门遗迹日均 ¤72，深入禁区 ¤58 —— 同一量级，各有各的极限。
      skus:['spirit_sword','storage_ring','spirit_lantern','talisman_robe','formation_disc','jade_gourd','black_iron','beast_bone','thunder_stone','spirit_silk','moon_dew','spirit_wood','foundation_pill','marrow_wash_pill','sect_pass','beast_tamer_permit','ancient_coin','star_chart','spirit_tea','dried_meat'],
      count:[1,3],qualityRange:[3,5],
      rare:{chance:0.10,skus:['spirit_sword','storage_ring','talisman_robe','foundation_pill','spirit_lantern','beast_tamer_permit','marrow_wash_pill']}
    },
    sect_outskirts:{
      // 宗门界的「近郊」——山门外围的灵田、散修遗弃的储物袋。
      // 没有这个档位的话，宗门界只剩宗门遗迹一个去处，
      // 玩家既没有「今天缺钱、明天就要用」的快钱选项，
      // 也没有不押上 5 天的稳妥选项。
      //
      // 货值必须和废土的「近郊」对标（满载毛均 ¤19–25）。
      // 宗门界的专属材料单价天然更高（灵草 ¤18 起，而废土的铆钉包才 ¤12），
      // 所以这里不能只堆宗门料 —— 得掺进山脚下也捡得到的普通货
      // （破布、空瓶、烂木板），否则满载毛均会冲到 ¤60 以上，
      // 「山外」直接变成宗门界最强档，把宗门遗迹压成废物。
      skus:['herb_lingcao','cinnabar_ore','junk_cloth','empty_bottle','burnt_board',
            'notebook','charcoal_bag','matches','junk_plastic','empty_can','plastic_bag'],
      count:[1,3],qualityRange:[1,2]
    }
  };

  function _randInt(lo,hi){return lo+Math.floor(Math.random()*(hi-lo+1));}

  /* 缺陷 D77：档位的战利品「长什么样」必须能被问出来。
   *
   * 以前 _DISPATCH_LOOT 是模块私有的，于是**只有一个读它的地方**：
   * _generateDispatchLoot。界面上想告诉玩家
   * 「这个人擅长挖药品，派去近郊没用（那边一件药都没有）」，
   * 根本无从下手 —— 战利品表在 core 里，界面在 ui 里，
   * 两边中间没有桥。
   *
   * 于是 D58 那个「按标签偏置战利品」的机制在派出去之前**完全不可见**：
   *   · 派个「搜索:医疗」的人去近郊 → 偏置静默失效（该档没有药品）
   *     玩家派出去才发现「他跟个普通人带回的没区别」
   *   · 派个「可靠」的人 → 品质 +1，夹在档位区间里可能完全没变化
   *     （近郊品质区间 1–3，可靠 +1 → 2–3，有变化；
   *       但 sect_outskirts 是 1–2，+1 → 2–2，退化成单点）
   *
   * 现在把这个口径导出来（只读，不含随机数）：
   *   dispatchLootSpec(tierKey) → {categories:{...}, qualityRange:[lo,hi]}
   * 界面据此告诉玩家「他在这个档位上的专长派不派得上」。
   *
   * 【PRNG 契约】这里是纯查表，一个随机数都不抽。 */
  function dispatchLootSpec(tierKey){
    var spec=_DISPATCH_LOOT[tierKey]||_DISPATCH_LOOT.suburb;
    var cats={};
    var skus=spec.skus||[];
    for(var i=0;i<skus.length;i++){
      var sku=ITEM_CATALOG[skus[i]];
      var cat=sku?sku.category:'';
      if(!cat)continue;
      cats[cat]=(cats[cat]||0)+1;
    }
    /* 稀有门槛会让槽位整个换成 rare.skus ——
     * 偏置是**在稀有过滤之后**才叠上去的（见 _generateDispatchLoot），
     * 所以「派得上」必须把稀有池也算进去：
     * 一个品类只出现在稀有清单里，它照样能在这趟里被偏置到。 */
    var rareCats={};
    var rareSkus=(spec.rare&&spec.rare.skus)||[];
    for(var j=0;j<rareSkus.length;j++){
      var rsku=ITEM_CATALOG[rareSkus[j]];
      var rcat=rsku?rsku.category:'';
      if(!rcat)continue;
      rareCats[rcat]=(rareCats[rcat]||0)+1;
    }
    return {
      tierKey:tierKey,
      categories:cats,
      categoryList:Object.keys(cats),
      rareCategories:rareCats,
      /* allCategories = 普通池 + 稀有池的并集。
       * 界面要判断「这个人擅长的品类在这个档位派得上吗」，
       * 用这个并集查表就行 —— 稀有池也算（偏置叠在稀有过滤之后）。 */
      allCategories:Object.keys(cats).concat(Object.keys(rareCats)).filter(function (c, i, a) {
        return a.indexOf(c) === i;
      }),
      qualityRange:(spec.qualityRange||[]).slice(),
      rareChance:(spec.rare&&typeof spec.rare.chance==='number')?spec.rare.chance:0
    };
  }

  /* 缺陷 D79：这趟能带回**几件**货、能撞上**多少**稀有货 —— 必须能问出来。
   *
   * 派出去之前，玩家要判断「这趟值不值 ¤96」，
   * 需要三个数：
   *   1. 件数（槽位数）—— 1 件和 5 件的货值差好几倍；
   *   2. 稀有命中率 —— 稀有品是单品价值差一个数量级的那一批；
   *   3. 最坏情况 —— 最少几件 × 最便宜的货 = 这趟的下限。
   *
   * 这三个数以前一个都拿不到：
   *   · count / rare.chance 在 _DISPATCH_LOOT 里，模块私有；
   *   · D77 导出了 rareChance，但 shop 和 ui 一次都没读过 ——
   *     **写了没人读**，等于没写。
   *
   * 口径必须和 _generateDispatchLoot 同源：
   *   · 件数范围 = spec.count（_randInt(lo,hi)，闭区间）；
   *   · 稀有门槛 = spec.rare.chance，**逐槽位**掷；
   *   · 期望稀有件数 = 件数期望 × chance。
   *
   * 【PRNG 契约】纯算术，一个随机数都不抽。 */
  function dispatchLootOdds(tierKey){
    var spec=_DISPATCH_LOOT[tierKey]||_DISPATCH_LOOT.suburb;
    var count=(spec.count||[1,1]).slice();
    var chance=(spec.rare&&typeof spec.rare.chance==='number')?spec.rare.chance:0;
    var rareSkus=(spec.rare&&spec.rare.skus)||[];
    var expectedCount=(count[0]+count[1])/2;
    /* 至少撞上一个稀有槽的概率：1-(1-p)^n，n 从最小件数到最大件数。
     * 取最小件数的那个值当**下限**，取最大件数的当**上限** ——
     * 因为件数本身也是随机的，玩家看到的是一个区间。 */
    var anyLow=(chance>0)?(1-Math.pow(1-chance,count[0])):0;
    var anyHigh=(chance>0)?(1-Math.pow(1-chance,count[1])):0;
    var anyExpected=(chance>0)?(1-Math.pow(1-chance,expectedCount)):0;
    return {
      tierKey:tierKey,
      /* 件数范围 —— 这趟带回几件 */
      count:count,
      countMin:count[0],
      countMax:count[1],
      countFixed:(count[0]===count[1]),
      expectedCount:expectedCount,
      /* 稀有门槛 */
      rareChance:chance,
      hasRare:chance>0,
      rareSkuCount:rareSkus.length,
      /* 至少撞上一个的概率（下限 / 期望 / 上限） */
      rareAnyLow:Math.round(anyLow*10000)/10000,
      rareAnyExpected:Math.round(anyExpected*10000)/10000,
      rareAnyHigh:Math.round(anyHigh*10000)/10000,
      /* 期望能撞上几个稀有槽 */
      expectedRareSlots:Math.round(expectedCount*chance*1000)/1000,
      /* 这个档位**有可能**撞上的稀有品（最多几件） */
      maxRareItems:(count[1]>=rareSkus.length)?rareSkus.length:count[1],
      /* 普通池 / 稀有池各自的品类 —— 用来判断「撞到稀有时专长还派不派得上」。
       *
       * 关键：偏置是**叠在稀有过滤之后**的（见 _generateDispatchLoot），
       * 所以稀有命中时池子里**只有稀有品**。
       * 一个品类只存在于普通池 → 撞到稀有槽时偏置完全失效。
       * 这条机制任何地方都没写过。 */
      commonCategories:_poolCategories(spec.skus||[]),
      rareCategories:_poolCategories(rareSkus)
    };
  }

  /* 缺陷 D79：一个池子里有哪些品类。
   *
   * 普通池要**排掉稀有品** —— 因为 _generateDispatchLoot 在不命中稀有时
   * 用的是 `spec.skus.filter(不是稀有品)`，池子比 skus 少。
   * 如果这里不排，D77 那句「这个品类在档位里派得上吗」就会把
   * 一个只在普通池存在的品类误判成稀有池也有。 */
  function _poolCategories(skus){
    var cats={};
    for(var i=0;i<skus.length;i++){
      var sku=ITEM_CATALOG[skus[i]];
      var cat=sku?sku.category:'';
      if(!cat)continue;
      cats[cat]=(cats[cat]||0)+1;
    }
    return cats;
  }

  /* 缺陷 D77：某个品类在这个档位上「派得上」吗？
   *
   * 偏置的机制在 _biasPool：把偏好品类的 SKU 在池子里多放一份。
   * 但池子里**一件都没有**的时候它直接原样返回 —— 偏置等于没做。
   * 这个判断必须和 _biasPool 用同一张表，不能各判各的。
   *
   * 稀有池也要算 —— 偏置叠在稀有过滤之后。 */
  function dispatchTierHasCategory(tierKey,category){
    var spec=_DISPATCH_LOOT[tierKey]||_DISPATCH_LOOT.suburb;
    var pools=[spec.skus||[], (spec.rare&&spec.rare.skus)||[]];
    for(var p=0;p<pools.length;p++){
      var skus=pools[p];
      for(var i=0;i<skus.length;i++){
        var sku=ITEM_CATALOG[skus[i]];
        if(sku&&sku.category===category)return true;
      }
    }
    return false;
  }

  /* 缺陷 D79：这个人的专长在**稀有槽**上派不派得上？
   *
   * core 的生成顺序是：
   *     稀有门槛 → _biasPool
   * 也就是稀有命中时，池子里**只有稀有品**，偏置叠在稀有池上。
   *
   * 于是有一条谁也没写过的机制：
   *   一个品类只存在于**普通池** → 撞到稀有槽时，这个人的专长
   *   **完全失效**（那槽位里一件他擅长的都没有）。
   *
   * 实测（探针 D79-b）：
   *   deepzone 稀有池 = 弹药/黑货/血清/手术包
   *     → 「搜索:电子」「搜索:食物」「搜索:机械」撞到稀有就废
   *   midrange 稀有池 = 抗生素/电压表/电路板
   *     → 只剩「搜索:医疗」在稀有槽上还有用
   *
   * 玩家完全无从知道这一点 ——
   * 界面上写的是「他擅长挖药」，但没说「撞到稀有货时他就不行了」。
   *
   * 口径必须与 _generateDispatchLoot 的稀有过滤同源：
   *   稀有池 = spec.rare.skus；
   *   普通池 = spec.skus 排掉稀有品。
   *
   * 【PRNG 契约】纯查表，一个随机数都不抽。 */
  function dispatchRarePoolCategories(tierKey){
    var spec=_DISPATCH_LOOT[tierKey]||_DISPATCH_LOOT.suburb;
    var rareSkus=(spec.rare&&spec.rare.skus)||[];
    if(!rareSkus.length)return null;
    return _poolCategories(rareSkus);
  }

  /* 缺陷 D78：品质偏移被档位区间夹住之后，**实际**是什么区间？
   *
   * 生成逻辑（_generateDispatchLoot）里，品质是这么算的：
   *     quality = randInt(range[0], range[1])
   *     quality += qualityShift
   *     if (quality < range[0]) quality = range[0]   ← 夹回下限
   *     if (quality > range[1]) quality = range[1]   ← 夹回上限
   *
   * 也就是说**偏移被夹在档位自己的品质区间里**。
   * 这不是 bug —— D58 就有注释说明「档位的品质区间是那条档位的性质，
   * 不该被人的标签改掉」。但**夹到什么程度，从来没人说**：
   *
   *   · 区间宽度 1（sect_outskirts [1,2]）：
   *       「可靠」+1 → [2,2]  = 品质是**确定的**，必然 2 级
   *       「不可靠」-1 → [1,1] = 必然 1 级
   *     这比「+1 级」强得多，也差得多。
   *   · 区间宽度 > 1：
   *       deepzone [2,5] +1 → 2→3, 3→4, 4→5, 5→5（夹回上限）
   *     也就是**区间顶端那一档的货一点没涨** ——
   *     「可靠」在这里实际只值 +0.5 级（期望值口径）。
   *
   * 界面上写的却是「带回的货品质 +1 级」——
   * 那是**偏移量**，不是**实际区间**，数字对不上。
   *
   * 现在把这个口径导出来（纯算术，不抽随机数）：
   *   dispatchQualityRange(tierKey, qualityShift)
   *     → {base:[lo,hi], effective:[lo,hi], shifted:bool,
   *        collapsed:bool, clamped:bool, effectValue:number}
   *
   * effectValue 是**期望口径**的实际收益：
   *   基准期望 = (base[0]+base[1])/2
   *   实际期望 = (effective[0]+effective[1])/2
   *   effectValue = 实际期望 - 基准期望
   * 夹成单点时 effectValue 是 ±1（满额），被夹时是 ±0.5 —— 一目了然。
   *
   * 【PRNG 契约】纯算术，一个随机数都不抽。 */
  function dispatchQualityRange(tierKey, qualityShift) {
    var spec=_DISPATCH_LOOT[tierKey]||_DISPATCH_LOOT.suburb;
    var range=spec.qualityRange||[1,3];
    var base=[range[0],range[1]];
    var shift=(typeof qualityShift==='number'&&isFinite(qualityShift))?qualityShift:0;
    var eff=[base[0]+shift,base[1]+shift];
    if(eff[0]<base[0])eff[0]=base[0];
    if(eff[1]>base[1])eff[1]=base[1];
    var baseMean=(base[0]+base[1])/2;
    var effMean=(eff[0]+eff[1])/2;
    return {
      tierKey:tierKey,
      base:base,
      effective:eff,
      shift:shift,
      /* 偏移完全没生效（夹回后区间跟基准一模一样） */
      dead:(eff[0]===base[0]&&eff[1]===base[1]&&shift!==0),
      /* 塌成单点 —— 品质是确定的，不是「区间」 */
      collapsed:(eff[0]===eff[1]),
      /* 被夹 —— 区间宽度比基准窄 */
      clamped:(eff[1]-eff[0])<(base[1]-base[0]),
      /* 期望口径的实际收益（可能是 0.5 这种「只值一半」的数） */
      effectValue:Math.round((effMean-baseMean)*100)/100,
      baseMean:baseMean,
      effectiveMean:effMean
    };
  }

  /* 缺陷 D58：战利品按委托人的偏好**偏置**。
   *
   * 关键约束：**抽取次数一位都不能多**。
   * 派遣的战利品生成是种子随机流的一部分 ——
   * 多抽一次就把整条流往后推，依赖固定种子的测试会飘
   * （同一个坑在 D41 / D57 摔过两次）。
   *
   * 所以这里用「**改池子**」而不是「多抽一次」的办法：
   * 把偏好品类的 SKU 在池子里**多放一份**，
   * 于是它们被抽中的概率翻倍，而抽 SKU 的那一次随机数照旧只抽一次。
   *
   * 偏置只在该派遣队带标签时生效 ——
   * 不带标签的派遣（所有既有测试与经济模型走的都是这条路）
   * 产出分布**一位都不变**。 */
  function _biasPool(skus,biasCats){
    if(!biasCats||!biasCats.length)return skus;
    var matched=[],rest=[];
    for(var i=0;i<skus.length;i++){
      var sku=ITEM_CATALOG[skus[i]];
      var cat=sku?sku.category:'';
      if(biasCats.indexOf(cat)!==-1)matched.push(skus[i]);
      else rest.push(skus[i]);
    }
    /* 池子里全是他擅长的品类 —— 不用偏置了（否则同一件货可能被抽两次）。 */
    if(!matched.length||!rest.length)return skus;
    /* 偏好品类各多放一份 → 权重 ×2。抽取次数不变。 */
    return rest.concat(matched,matched);
  }

  function _generateDispatchLoot(destination,bias){
    var spec=_DISPATCH_LOOT[destination]||_DISPATCH_LOOT.suburb;
    var count=_randInt(spec.count[0],spec.count[1]);
    var loot=[];
    var biasCats=(bias&&bias.categories)||null;
    var qualityShift=(bias&&typeof bias.quality==='number')?bias.quality:0;
    for(var i=0;i<count;i++){
      var skus=spec.skus.slice();
      /* 稀有门槛由**数据**决定（spec.rare），生成函数不认档位名。
       *
       * 以前这里是两个写死的 `destination==='midrange'` / `destination==='deepzone'`
       * 分支，结果 sect_ruins 完全没有稀有门槛 ——
       * 而它的 SKU 单价均值 ¤383、品质 3–5，
       * 「一把 ¤1500 的储物戒」于是有 35% 的概率出现在每个槽位上。
       * 实测宗门遗迹日均净期望 ¤137，是深入禁区（¤58）的 2.36 倍：
       * 5 天的中途档完胜 7 天的最远档，换界从取舍变成了纯赚。
       *
       * 关键在于门槛的**方向**：
       *   稀有品不是「命中就独占一个槽位」，而是「这个槽位有 chance 的概率抽到稀有品，
       *   否则抽普通货（普通货里必须排掉稀有品本身）」。
       * 如果普通池不排掉稀有品，那 10% 的概率换来的是一把必出的 ¤1500 储物戒，
       * 期望值反而**涨**上去了（实测 ¤137 → ¤171）—— 门槛变成了放大器。
       *
       * chance=0 的档位：**门槛依然生效**，只是永远不命中 ——
       * 于是稀有品一件都出不来。
       * 这里不能写成 `spec.rare.chance>0` —— 那样 chance=0 会把整个门槛跳过，
       * 稀有品又回到普通池里，等于「没设门槛」。
       * （写错的话，chance=0 的档位会退化成「稀有品 100% 出现」，
       *   比没有门槛还糟。）
       *
       * 现在每个档位自己声明 rare:{chance, skus}，
       * 稀有品严格按 chance 出现，且不出现在普通池里。
       * 加新档位不会再漏掉这道门。 */
      if(spec.rare&&spec.rare.skus&&spec.rare.skus.length){
        if(Math.random()<spec.rare.chance){
          skus=spec.rare.skus.slice();
        }else{
          var commons=spec.skus.filter(function(s){return spec.rare.skus.indexOf(s)===-1;});
          skus=commons.length?commons:spec.skus.slice();
        }
      }
      /* 缺陷 D58：偏好品类的 SKU 在池子里多放一份（权重 ×2）。
       *
       * 放在稀有门槛**之后** —— 门槛命中时槽位里只有稀有品，
       * 那是档位的性质（贵重品不许被偏好冲淡）。
       * 抽取次数不变：还是那一次 Math.random()。 */
      skus=_biasPool(skus,biasCats);
      var skuId=skus[Math.floor(Math.random()*skus.length)];
      var quality=_randInt(spec.qualityRange[0],spec.qualityRange[1]);
      /* 缺陷 D58：品质修正由委托人的标签决定。
       *
       * 「可靠」/「擅长野外搜索」这类人带回的货好一点，
       * 「不可靠」的差一点。品质区间**夹在档位自己的区间里** ——
       * 派遣档位的品质区间是那条档位的性质（郊区就是破货），
       * 不该被人的标签改掉。 */
      if(qualityShift){
        quality+=qualityShift;
        if(quality<spec.qualityRange[0])quality=spec.qualityRange[0];
        if(quality>spec.qualityRange[1])quality=spec.qualityRange[1];
      }
      loot.push(createItem(skuId,{quality:quality,origin:'salvage',
        /* 缺陷 D41：派遣捡回来的货是自己翻出来的，没有仿品问题，
         * 直接标成已鉴定（不必让玩家查一遍自己的战利品）。 */
        appraised:true,appraisal:{verdict:'authentic',confidence:1,method:'trust'}}));
    }
    return loot;
  }

  /* ─── 日推进 ─────────────────────────────────────────────────────
   * advanceDay(state) → DayResult
   ─────────────────────────────────────────────────────────────────── */
  /* ─── 生产设施与配方 ─────────────────────────────────────────────
   * 机器区（baseState.freeGrid）放的是机器，不是货架——它和仓库是分开的
   * 两块地方：仓库堆货，机器区跑生产。
   *
   * 数值原则：成品的目录价合计 ≈ 原料合计的 2–3 倍。这个倍数就是玩家愿意
   * 花钱买机器、烧电、等天数的全部理由。失败率再把差价削回去一部分——
   * 所以「炼废了」是设计内的风险，不是 bug，越贵的配方废得越狠。
   */
  var MACHINE_DEFS={
    smelter:{
      key:'smelter',label:'熔炉',icon:'🔥',w:2,h:2,cost:300,world:'wasteland_nuclear',
      desc:'把废铁废铜熔成规整的金属锭。废土上最常见的第一台机器。',
      /* 拆解回收价与升级价。
       *
       * 以前这两件事**根本不存在** —— 机器区是个只进不出的单向门：
       * 买进来的机器永远拆不掉、机器区永远是固定 4×3，
       * 于是「机器区已经排满。先腾个位置。」这句话是骗人的：
       * 玩家没有任何办法腾出位置（缺陷 D14）。
       * 回收价取原价一半：机器拆了就没了，这是有代价的腾挪，不是无损退货。 */
      scrapValue:150,upgradeCost:[240,420],
      recipes:['melt_iron','melt_copper','melt_steel','alloy_brass']
    },
    workbench:{
      key:'workbench',label:'装配台',icon:'🔧',w:2,h:1,cost:420,world:'wasteland_nuclear',
      desc:'把零件拼成整机。单价最高的产品出在这里，也最容易烧板子。',
      scrapValue:210,upgradeCost:[340,600],
      recipes:['fix_board','build_drill','build_inverter','build_radio']
    },
    chem_still:{
      key:'chem_still',label:'化工台',icon:'⚗️',w:2,h:1,cost:380,world:'wasteland_nuclear',
      desc:'提纯与合成腐蚀性药剂，气味很大，成品单价不低。',
      scrapValue:190,upgradeCost:[300,540],
      recipes:['refine_acid','make_toxin','make_coolant']
    },
    alchemy_furnace:{
      key:'alchemy_furnace',label:'丹炉',icon:'🏺',w:2,h:2,cost:650,world:'xianxia_sect',
      desc:'灵霄宗门界的看家本事。原料便宜、丹药极贵，但炼制失败会出一炉废丹。',
      scrapValue:325,upgradeCost:[520,900],
      recipes:['alchemy_qi','alchemy_spirit','alchemy_heal','alchemy_toxic','alchemy_marrow']
    },
    talisman_desk:{
      key:'talisman_desk',label:'符箓台',icon:'🔯',w:1,h:1,cost:300,world:'xianxia_sect',
      desc:'朱砂落纸，画得出阵盘与令牌。占地小，适合塞在角落。',
      recipes:['make_talisman','carve_token']
    },
    spirit_field:{
      key:'spirit_field',label:'灵田',icon:'🌱',w:2,h:2,cost:200,world:'xianxia_sect',
      desc:'种下药种，几天后收一茬灵草。所有丹方的最上游。',
      scrapValue:100,upgradeCost:[160,280],
      recipes:['grow_lingcao','grow_huoyan']
    }
  };

  /* 机器最高等级。升到 LV3 为止（与固定设施一致）。 */
  var MACHINE_MAX_LEVEL=3;

  // 每道配方：吃 inputs、烧 days 天、出 output。failChance 命中则只出 failOutput。
  var RECIPE_DEFS={
    /* ── 熔炉 ── */
    melt_iron:{
      id:'melt_iron',machine:'smelter',label:'熔炼铁锭',days:1,failChance:0.08,
      inputs:[{skuId:'junk_metal',qty:4}],
      output:{skuId:'iron_ingot_1kg',qty:2,qualityRange:[2,4]},
      failOutput:{skuId:'slag',qty:1}
    },
    melt_copper:{
      id:'melt_copper',machine:'smelter',label:'熔炼铜管',days:1,failChance:0.10,
      inputs:[{skuId:'copper_wire',qty:1},{skuId:'junk_metal',qty:2}],
      output:{skuId:'copper_pipe_30',qty:2,qualityRange:[2,4]},
      failOutput:{skuId:'slag',qty:1}
    },
    melt_steel:{
      id:'melt_steel',machine:'smelter',label:'熔炼钢管',days:1,failChance:0.10,
      inputs:[{skuId:'iron_ingot_1kg',qty:1},{skuId:'charcoal_bag',qty:1}],
      output:{skuId:'steel_pipe_50',qty:2,qualityRange:[3,5]},
      failOutput:{skuId:'slag',qty:2}
    },
    alloy_brass:{
      id:'alloy_brass',machine:'smelter',label:'炼黄铜',days:2,failChance:0.15,
      inputs:[{skuId:'copper_pipe_30',qty:1},{skuId:'tin_sheet',qty:1}],
      output:{skuId:'brass_rod',qty:3,qualityRange:[3,5]},
      failOutput:{skuId:'slag',qty:2}
    },
    /* ── 装配台 ── */
    fix_board:{
      id:'fix_board',machine:'workbench',label:'修复电路板',days:1,failChance:0.15,
      inputs:[{skuId:'circuit_board_broken',qty:2},{skuId:'transistor_pack',qty:1}],
      output:{skuId:'circuit_board',qty:2,qualityRange:[2,4]},
      failOutput:{skuId:'burnt_board',qty:1}
    },
    build_drill:{
      id:'build_drill',machine:'workbench',label:'组装电动工具',days:2,failChance:0.12,
      inputs:[{skuId:'iron_ingot_1kg',qty:1},{skuId:'bearing_pack',qty:1},{skuId:'screw_bag',qty:1}],
      output:{skuId:'power_drill',qty:1,qualityRange:[3,5]},
      failOutput:{skuId:'burnt_board',qty:1}
    },
    build_inverter:{
      id:'build_inverter',machine:'workbench',label:'组装逆变器',days:2,failChance:0.18,
      inputs:[{skuId:'circuit_board',qty:1},{skuId:'capacitor_pack',qty:1},{skuId:'relay_module',qty:1}],
      output:{skuId:'power_inverter',qty:2,qualityRange:[3,5]},
      failOutput:{skuId:'burnt_board',qty:2}
    },
    build_radio:{
      id:'build_radio',machine:'workbench',label:'组装电台',days:3,failChance:0.20,
      inputs:[{skuId:'radio_module',qty:1},{skuId:'antenna',qty:1},{skuId:'circuit_board',qty:1}],
      output:{skuId:'radio_station',qty:2,qualityRange:[3,5]},
      failOutput:{skuId:'burnt_board',qty:2}
    },
    /* ── 化工台 ── */
    refine_acid:{
      id:'refine_acid',machine:'chem_still',label:'提纯硫酸',days:1,failChance:0.18,
      inputs:[{skuId:'solvent_1l',qty:1}],
      output:{skuId:'acid_1l',qty:2,qualityRange:[3,5],purityRange:[3,5]},
      failOutput:{skuId:'bleach_1l',qty:1}
    },
    make_toxin:{
      id:'make_toxin',machine:'chem_still',label:'调配毒液',days:2,failChance:0.22,
      inputs:[{skuId:'acid_1l',qty:1},{skuId:'glycerin_500',qty:1}],
      output:{skuId:'toxic_extract',qty:3,qualityRange:[3,5],purityRange:[3,5]},
      failOutput:{skuId:'bleach_1l',qty:2}
    },
    make_coolant:{
      id:'make_coolant',machine:'chem_still',label:'调和冷却液',days:1,failChance:0.12,
      inputs:[{skuId:'bleach_1l',qty:1},{skuId:'water_industrial_10l',qty:1}],
      output:{skuId:'coolant_2l',qty:3,qualityRange:[3,5],purityRange:[3,5]},
      failOutput:{skuId:'bleach_1l',qty:1}
    },
    /* ── 丹炉 ── */
    alchemy_qi:{
      id:'alchemy_qi',machine:'alchemy_furnace',label:'炼回气丹',days:2,failChance:0.20,
      inputs:[{skuId:'herb_lingcao',qty:3},{skuId:'cinnabar_ore',qty:1}],
      output:{skuId:'qi_pill',qty:2,qualityRange:[2,4]},
      failOutput:{skuId:'waste_pill',qty:2}
    },
    alchemy_spirit:{
      id:'alchemy_spirit',machine:'alchemy_furnace',label:'炼凝神丹',days:3,failChance:0.25,
      inputs:[{skuId:'herb_lingcao',qty:2},{skuId:'spirit_sand',qty:2},{skuId:'spirit_essence',qty:1}],
      output:{skuId:'spirit_pill',qty:2,qualityRange:[3,5]},
      failOutput:{skuId:'waste_pill',qty:2}
    },
    alchemy_heal:{
      id:'alchemy_heal',machine:'alchemy_furnace',label:'炼疗伤丹',days:3,failChance:0.25,
      inputs:[{skuId:'herb_lingzhi',qty:1},{skuId:'spirit_essence',qty:1}],
      output:{skuId:'healing_pill',qty:1,qualityRange:[3,5]},
      failOutput:{skuId:'waste_pill',qty:2}
    },
    alchemy_toxic:{
      id:'alchemy_toxic',machine:'alchemy_furnace',label:'炼毒丹',days:2,failChance:0.22,
      inputs:[{skuId:'toxic_extract',qty:2},{skuId:'herb_huoyan',qty:2}],
      output:{skuId:'toxic_pill',qty:2,qualityRange:[3,5]},
      failOutput:{skuId:'waste_pill',qty:2}
    },
    alchemy_marrow:{
      id:'alchemy_marrow',machine:'alchemy_furnace',label:'炼洗髓丹',days:7,failChance:0.40,
      inputs:[{skuId:'beast_core',qty:1},{skuId:'spirit_stone',qty:1},{skuId:'herb_lingzhi',qty:2}],
      output:{skuId:'marrow_pill',qty:1,qualityRange:[3,5]},
      failOutput:{skuId:'waste_pill',qty:3}
    },
    /* ── 符箓台 ── */
    make_talisman:{
      id:'make_talisman',machine:'talisman_desk',label:'画阵盘',days:2,failChance:0.20,
      inputs:[{skuId:'talisman_paper',qty:2},{skuId:'cinnabar_ink',qty:1}],
      output:{skuId:'formation_disc',qty:1,qualityRange:[3,5]},
      failOutput:{skuId:'talisman_paper',qty:1}
    },
    carve_token:{
      id:'carve_token',machine:'talisman_desk',label:'刻宗门令牌',days:1,failChance:0.15,
      inputs:[{skuId:'cinnabar_ink',qty:1},{skuId:'spirit_sand',qty:1}],
      output:{skuId:'sect_token',qty:1,qualityRange:[3,5]},
      failOutput:{skuId:'talisman_paper',qty:1}
    },
    /* ── 灵田 ── */
    grow_lingcao:{
      id:'grow_lingcao',machine:'spirit_field',label:'种灵草',days:4,failChance:0.15,
      inputs:[{skuId:'seed_herb',qty:1},{skuId:'soil_bag',qty:1}],
      output:{skuId:'herb_lingcao',qty:6,qualityRange:[2,4]},
      failOutput:{skuId:'soil_bag',qty:1}
    },
    grow_huoyan:{
      id:'grow_huoyan',machine:'spirit_field',label:'种火炎花',days:5,failChance:0.20,
      inputs:[{skuId:'seed_herb',qty:1},{skuId:'charcoal_bag',qty:1}],
      output:{skuId:'herb_huoyan',qty:3,qualityRange:[3,5]},
      failOutput:{skuId:'soil_bag',qty:1}
    }
  };

  function machineDef(key){return MACHINE_DEFS[key]||null;}
  function recipeDef(id){return RECIPE_DEFS[id]||null;}

  /* 机器区容量：随「仓储」设施等级一起长。
   *
   * 以前机器区是**写死的 4×3**（12 格），而且界面上完全看不出来：
   * 玩家只看到「机器区已经排满。先腾个位置。」，
   *  却既不知道机器区有多大、也不知道自己能扩、
   *  更没有任何办法腾出位置 —— 机器区是个只进不出的单向门（缺陷 D14）。
   *
   * 现在：仓储每升一级，机器区多一排（与仓库同节奏）。
   * 玩家拆掉一台机器就能腾出它的格子，机器区因此是能进能出的。 */
  function machineZoneRows(storageLevel){
    return 3 + Math.max(0, Math.min(3, storageLevel||0));
  }

  // 一道配方在给定机器等级下的实际失败率：机器越好越稳
  function recipeFailChance(recipe,machineLevel){
    var base=recipe.failChance||0;
    var relief=Math.max(0,(machineLevel||1)-1)*0.04;
    return Math.max(0.02,base-relief);
  }

  /* 缺陷 D80：机器等级减免失败率的**口径查询**。
   *
   * 以前这个口径只存在于两个地方：
   *   · core 的 recipeFailChance（真正判失败的那一处）；
   *   · 界面上直接写 recipe.failChance（**配方基准值**）。
   *
   * 于是机器升级（每级减免 4 个百分点）这件事在界面上**完全隐形**：
   *   · 一台 LV3 的机器，实际失败率比面板写的低 8 个百分点；
   *   · 面板上每台机器写的是同一个数（配方基准），
   *     一台升满级的机器和一台没升过的看起来一模一样；
   *   · 升级按钮只写「升级 LV3 ¤420」，
   *     玩家花 ¤420 换来的那 8 个百分点，面板上一个字都没提。
   *
   * 现在把口径收在一处，界面只查表：
   *   machineFailRates(machineKey, level) → {recipeId: 实际失败率}
   *
   * 【PRNG 契约】纯算术，一个随机数都不抽。
   *
   * 顺带把浮点尾巴处理掉：
   *   base 0.2、relief 0.04 → 0.2 - 0.08 = 0.12000000000000001。
   *   这在显示上会变成「12.000000000000001%」这种难看的串，
   *   所以这里统一保留 4 位小数（万分之一的失败率差别没有意义）。
   */
  function machineFailRates(machineKey, level){
    var def=MACHINE_DEFS[machineKey];
    var out={};
    if(!def)return out;
    var rids=def.recipes||[];
    for(var i=0;i<rids.length;i++){
      var r=RECIPE_DEFS[rids[i]];
      if(!r)continue;
      out[rids[i]]=Math.round(recipeFailChance(r,level)*10000)/10000;
    }
    return out;
  }

  /* 单个配方在某等级下的失败率（界面按需查表用）。
   * 与 recipeFailChance 同源，只多了浮点收尾。 */
  function recipeFailRate(recipe,level){
    if(!recipe)return 0;
    return Math.round(recipeFailChance(recipe,level)*10000)/10000;
  }

  /* 缺陷 D81：失败的产物 —— 配方卡上必须看得见。
   *
   * 每道有失败率的配方都声明了 `failOutput`：
   *   melt_iron    → 炉渣×1        （成功得 铁锭1kg×2）
   *   alchemy_heal → 废丹×2        （成功得 疗伤丹×1）
   *   grow_lingcao → 培养土2kg×1   （成功得 灵草×6）
   *
   * 失败**不是「什么都没有」** —— 失败时玩家拿到的是一堆废料。
   * 这件事对损益的影响极大：
   *   熔炼铁锭：成功 ¤40，失败 ¤6 —— 差 34
   *   自制电台：成功 ¤640，失败 ¤24 —— 差 616
   *   洗髓丹：  成功 ¤1200，失败 ¤66 —— 差 1134
   *
   * 而机器区的配方卡以前只写「失败率 8%」——
   * **失败时出什么货、值多少、占几格，一个字都没有。**
   * 玩家能算出失败率，但算不出失败后手里是什么、
   * 亏多少、会不会把仓库堵住。
   *
   * 而且失败产物**可能比成品还占地方**：
   *   alchemy_heal   失败 2 格 vs 成品 1 格
   *   alchemy_marrow 失败 3 格 vs 成品 1 格
   * 失败不只是亏钱，还堵仓库。
   *
   * 口径收在这里（core），界面只查表：
   *   recipeFailOutput(recipe) → {skuId, qty, name, unitPrice, totalValue, cells}
   *
   * 【PRNG 契约】纯查表，一个随机数都不抽。 */
  function recipeFailOutput(recipe){
    if(!recipe||!recipe.failOutput)return null;
    var spec=recipe.failOutput;
    var item=ITEM_CATALOG[spec.skuId]||{};
    var qty=spec.qty||1;
    var unit=item.basePrice||0;
    return {
      skuId: spec.skuId,
      qty: qty,
      name: item.name||spec.skuId,
      unitPrice: unit,
      totalValue: unit*qty,
      cells: (item.w||1)*(item.h||1)*qty,
      w: item.w||1,
      h: item.h||1
    };
  }

  /* 一道配方的成功产物（同一口径，界面一起显示才能比）。
   * 成功产物没有失败率减免的概念，就是目录价 × 数量。 */
  function recipeSuccessOutput(recipe){
    if(!recipe||!recipe.output)return null;
    var spec=recipe.output;
    var item=ITEM_CATALOG[spec.skuId]||{};
    var qty=spec.qty||1;
    var unit=item.basePrice||0;
    return {
      skuId: spec.skuId,
      qty: qty,
      name: item.name||spec.skuId,
      unitPrice: unit,
      totalValue: unit*qty,
      cells: (item.w||1)*(item.h||1)*qty,
      w: item.w||1,
      h: item.h||1
    };
  }

  function createMachine(machineKey,overrides){
    var def=MACHINE_DEFS[machineKey];
    if(!def)throw new Error('Unknown machine: '+machineKey);
    overrides=overrides||{};
    return {
      id: overrides.id||_uid(),
      machineKey: machineKey,
      name: def.label,
      icon: def.icon,
      w: def.w,
      h: def.h,
      level: overrides.level||1,
      /* 机器的「世界归属」。
       * 以前这个字段根本不存在 —— 世界的约束只在**买机器**那一刻查一次，
       * 于是「在宗门界买的丹炉」换到核爆废土之后照样能开丹方，
       * 「废土的熔炉」在宗门界也能熔铁。世界约束对已购物品完全失效。
       * 把它落到机器身上，换界之后这台机器就还是那台机器的手艺。 */
      world: def.world||null
    };
  }

  /* 开始一项生产：只登记任务，扣料与产出入库由调用方负责
   * （商店侧要用自己的仓库与待领区逻辑）。 */
  function createProductionJob(recipeId,machineId,machineLevel,startedDay){
    var recipe=RECIPE_DEFS[recipeId];
    if(!recipe)return null;
    return {
      id:_uid(),
      recipeId:recipeId,
      machineId:machineId,
      machineLevel:machineLevel||1,
      daysLeft:recipe.days,
      totalDays:recipe.days,
      startedDay:startedDay||1
    };
  }

  // 判定一项完成的生产，返回 {failed, items:[...]}
  function resolveProduction(job){
    var recipe=RECIPE_DEFS[job&&job.recipeId];
    if(!recipe)return {failed:false,items:[]};
    var failed=Math.random()<recipeFailChance(recipe,job.machineLevel);
    var spec=failed?(recipe.failOutput||recipe.output):recipe.output;
    if(!spec)return {failed:failed,items:[]};
    var items=[];
    for(var i=0;i<(spec.qty||1);i++){
      var opts={origin:'craft'};
      if(spec.qualityRange){
        opts.quality=_randInt(spec.qualityRange[0],spec.qualityRange[1]);
      }
      if(spec.purityRange){
        opts.purity=_randInt(spec.purityRange[0],spec.purityRange[1]);
      }
      try{items.push(createItem(spec.skuId,opts));}catch(e){}
    }
    return {failed:failed,items:items};
  }

  // 仓库里有没有足够的料
  function _countInGrid(grid,skuId){
    var n=0;
    Object.keys(grid.items||{}).forEach(function(id){
      var entry=grid.items[id];
      if(entry&&entry.item&&entry.item.skuId===skuId)n++;
    });
    return n;
  }

  function canStartRecipe(state,recipeId){
    var recipe=RECIPE_DEFS[recipeId];
    if(!recipe||!state||!state.grid)return false;
    for(var i=0;i<recipe.inputs.length;i++){
      var need=recipe.inputs[i];
      if(_countInGrid(state.grid,need.skuId)<need.qty)return false;
    }
    return true;
  }

  function advanceDay(state){
    var result={ok:true,day:state.day,expired:[],events:[],warnings:[]};

    var grid=state.grid;
    if(grid){
      Object.keys(grid.items).forEach(function(id){
        var entry=grid.items[id];
        var item=entry.item;
        if(item.expiry!=null){
          item.expiry--;
          if(item.expiry<=0){
            remove(grid,id);
            result.expired.push(id);
            result.events.push('物品「'+item.name+'」已过期并移除。');
          }else if(item.expiry<=3){
            result.warnings.push('物品「'+item.name+'」还有 '+item.expiry+' 天保质期。');
          }
        }
        if(item.agedDays!=null){
          item.agedDays++;
        }
      });
    }

    // 柜台上的货同样要结算保质期。
    // 柜台货存在 state._counterItems 里，不在 grid.items 里，
    // 上面那段遍历碰不到它 —— 药、种子、食品放进柜台就能无限期存放。
    // 这里与仓库走同一套逻辑：到期直接移除并释放台面槽位。
    var counterItems=state._counterItems;
    if(counterItems){
      var slots=(state.counterState&&state.counterState.slots)||[];
      Object.keys(counterItems).forEach(function(id){
        var item=counterItems[id];
        if(!item)return;
        // 陈年酒也要在柜台上继续变陈年（collector 溢价看的是 agedDays）
        if(item.agedDays!=null)item.agedDays++;
        if(item.expiry==null)return;
        item.expiry--;
        if(item.expiry<=0){
          delete counterItems[id];
          // 释放槽位：过期移除不能把货塞回仓库（仓库满时会丢货）
          for(var i=0;i<slots.length;i++){
            if(slots[i]===id){slots[i]=null;break;}
          }
          result.expired.push(id);
          result.events.push('柜台上的「'+item.name+'」已过期并被清走。');
        }else if(item.expiry<=3){
          result.warnings.push('柜台上的「'+item.name+'」还有 '+item.expiry+' 天保质期。');
        }
      });
    }

    /* 待领区（returnedLoot）同样要结算保质期与陈年。 —— 缺陷 D22
     *
     * 待领区是仓库之外的第三种存放形态：派遣带回的战利品、
     * 订购到货仓库放不下的货、仓储缩减挤出来的货，都堆在这儿。
     *
     * 以前 advanceDay 只结算 grid.items 与 _counterItems ——
     * 待领区不在任何一趟遍历里。于是：
     *   · 带保质期的货（止痛药 365 天、 antidote 180 天、灵茶 540 天…）
     *     在待领区里躺着，expiry 一天都不减 —— 永远是「新鲜」的；
     *   · 陈年酒在待领区里 agedDays 不涨 —— collector 溢价永远拿不到；
     *   · 玩家把过期面包往待领区一塞，它就在那儿免检躺到天荒地老。
     *
     * 也就是说：待领区 = 免检仓库。玩家只要把货塞进去不过期，
     * 就能把短保质期的品（新鲜蔬菜 3 天、发芽土豆 5 天、面包 5 天）
     * 无限期地当新品卖。
     *
     * 而且这里有个更隐蔽的坑：expiry 是 createItem 时按**当前天**快照的，
     * 不会补算等待的那些天。所以「在待领区躺 40 天再领回来」的货，
     * 保质期还是原值 —— 它在待领区的那些天被彻底跳过了。
     *
     * 修法：待领区与仓库走**同一套**结算逻辑。
     * 到期的直接清走（不塞回仓库 —— 仓库满时会丢货），
     * 临期的进 warnings。
     *
     * 顺序说明：待领区必须在派遣归来之前结算。
     * 派遣带回来的战利品是**今天**才生成的，
     * 它不该在生成当天就被判过期 —— 药品过期是 180 天后的事。
     * 但 core.advanceDay 里「派遣归来」这一步在函数末尾，
     * 而这里的待领区结算在它之前，于是当天新带回的货不在这一趟里，
     * 下一趟结算时它的 expiry 才第一次递减 —— 正确的。 */
    var waiting=state.returnedLoot;
    if(Array.isArray(waiting)&&waiting.length){
      var keptWaiting=[];
      waiting.forEach(function(item){
        if(!item)return;
        if(item.agedDays!=null)item.agedDays++;
        if(item.expiry==null){keptWaiting.push(item);return;}
        item.expiry--;
        if(item.expiry<=0){
          result.expired.push(item.id);
          result.events.push('待领区的「'+item.name+'」已过期并被清走。');
        }else if(item.expiry<=3){
          result.warnings.push('待领区的「'+item.name+'」还有 '+item.expiry+' 天保质期。');
          keptWaiting.push(item);
        }else{
          keptWaiting.push(item);
        }
      });
      state.returnedLoot=keptWaiting;
    }

    var market=state.market;
    if(market){
      market.day=state.day;
      /* 行情冲击的正确模型：
       *
       * 一次冲击是「把某个品类的系数抬/压 delta，持续 duration 天，然后回到原处」。
       * 所以：加一次 → 保持 → 精确还原。
       *
       * 原实现三处都错了：
       *   1. 「加」的那一步每天都执行，而「减」只执行一次。
       *      delta=+0.5、duration=3 时，系数走到 1.5 → 2.0 → 2.0，
       *      到期只减一次 0.5，净残留 +0.5 —— 每轮冲击都往上抬一层。
       *   2. 回退时用 _clamp(..., 0.5, 3) 去夹一个「已经被抬高的数」，
       *      于是残留被夹在 0.5~3 之间，基线永远回不到 1.0。
       *   3. 多个冲击叠在同一品类上时，各自把自己的 delta 从「共享的系数」里减，
       *      互相踩：+0.5 与 -0.4 叠加两天后停在 1.1，两个冲击的意图都没了。
       *
       * 修法：把「基线」和「当前系数」分开存。
       *   baselines[cat] —— 该品类的基线系数（没有冲击时就是它本身的系数）
       *   coefficients[cat] = baselines[cat] + 所有在生效冲击的 delta 之和
       *
       * 冲击只在「接手的那一天」加一次 delta，之后每天只是倒计时。
       * 到期时把那条 delta 从和里摘掉，系数自动回到正确的值；
       * 全部摘完时系数精确等于基线。
       *
       * 这样叠加也是对的：+0.5 与 -0.4 同品类叠加，
       * 系数是 1.0 + 0.5 - 0.4 = 1.1，两条先后到期后精确回到 1.0。
       */
      var baselines=market.baselines;
      if(!baselines || typeof baselines!=='object') baselines=market.baselines={};

      // 重建当前系数：基线 + 所有在生效冲击的 delta 之和。
      // 这样到期只要把那条 delta 摘掉，系数自动落到正确的值。
      //
      // 钳制区间用 [0.5, 3] —— 和审计口径、注释、以及旧实现的回退区间一致。
      // 早先这里写的是 [0.2, 5]，两处对不上：
      // 两个「价格暴跌」冲击叠在同一个品类上时，
      // 1.0 - 0.4 - 0.4 = 0.2，正好从 [0.2,5] 的下界漏出去，
      // 落到文档承诺的 0.5~3 之外 —— 物价跌到两折。
      // 一次「货多到砸价」不该和另一次叠加成两折，
      // 钳到 0.5 就够了：最多腰斩，不会归零。
      function _recompute(cat){
        var base=(typeof baselines[cat]==='number' && isFinite(baselines[cat])) ? baselines[cat] : 1.0;
        var sum=0;
        market.pendingShocks.forEach(function(sh){
          if(sh && sh.category===cat) sum+=sh.delta;
        });
        // 断供期间该品类被钉在 3.0（断供就暴涨，这是设计意图）。
        // 断供优先级高于冲击：断供是「彻底没有货」，不是「货多了一点」。
        if(market.stockout && market.stockout[cat]>0){
          market.coefficients[cat]=MARKET_STOCKOUT_COEF;
          return;
        }
        market.coefficients[cat]=_clamp(base+sum,0.5,3);
      }

      /* 受影响的品类：这一轮里接手了冲击的、或者有冲击到期的。
       * 两者都要重算 ——
       *   · 接手：系数要加上新的 delta
       *   · 到期：最后一条走掉时，这个品类不在「还在生效的」名单里，
       *           但它的系数还停在冲击时的值上，必须显式重算才能回到基线。
       * 早先漏了后者，于是「冲击到期」后系数永远停在 1.5 不下来。
       */
      var affected={};

      /* 新建一条冲击，并当场把基线定下来。
       *
       * 基线必须在「创建的那一刻」定，不能等到第二天第一次 tick 时才定 ——
       * 因为创建的那一刻系数还没被这条冲击动过，此刻的系数就是真基线。
       * 如果拖到第二天再定，那时系数已经含了这条冲击的 delta，
       * 把它当基线记下来，冲击一到期系数就停在涨价后的值上，涨价永久化。
       */
      function _newShock(cat, delta, duration){
        var base=baselines[cat];
        if(typeof base!=='number' || !isFinite(base)){
          /* 缺陷 D16：断供期间该品类的系数被**钉在 3.0**（断供就暴涨，是设计意图）。
           * 以前这里直接拿「当前系数」当基线，于是断供中新建的冲击
           * 会把基线定成 3.0 —— 冲击到期后系数停在 3.0，
           * 而断供一结束基线就被这个 3.0 覆盖，**涨价永久化**。
           *
           * 实测：旧存档（没有 baselines 表）+ 断供中 + 期间新建冲击，
           * 10 天后系数仍停在 3.000，baselines.water = 3 —— 永不回落。
           *
           * 修法：断供期间的基线**必须**从 stockoutBaselines 里取
           * （断供开始的那一刻记下的），而不是从被钉住的当前系数里取。
           * 连那份都没有（旧档）就回默认基线 1.0 ——
           * 宁可基线偏一点，也不能把 3.0 焊死成永久状态。 */
          var so=market.stockoutBaselines;
          if(market.stockout && market.stockout[cat]>0 &&
             so && typeof so[cat]==='number' && isFinite(so[cat])){
            base=so[cat];
          } else {
            var current=market.coefficients[cat];
            if(typeof current!=='number' || !isFinite(current)) current=1.0;
            // 同品类可能已经有别的冲击在生效，当前系数里含着它们的 delta，
            // 基线要减掉才是真正的起点。
            base=current-_liveDelta(cat, null);
            if(typeof base!=='number' || !isFinite(base)) base=1.0;
            // 断供中却没记住基线：宁可回默认基线，也不拿 3.0 当基线。
            if(market.stockout && market.stockout[cat]>0) base=1.0;
          }
          baselines[cat]=base;
        }
        return {category:cat, delta:delta, duration:duration, base:base};
      }

      /* 某个品类当前生效中的冲击的 delta 之和。
       *
       * 不变式：coefficients[cat] = baselines[cat] + sum(生效中的 delta)
       */
      function _liveDelta(cat, exclude){
        var sum=0;
        market.pendingShocks.forEach(function(o){
          if(o && o!==exclude && o.category===cat) sum+=o.delta;
        });
        return sum;
      }

      var still=[];
      market.pendingShocks.forEach(function(shock){
        if(!shock || !shock.category) return;
        affected[shock.category]=true;

        // 第一步：确认基线。
        // 正常路径下基线在创建冲击时就定好了（见 _newShock），
        // 这里只是兜底：处理旧档里那些没有 base 字段的冲击。
        if(shock.base===undefined){
          var base=baselines[shock.category];
          if(typeof base!=='number' || !isFinite(base)){
            var current=market.coefficients[shock.category];
            if(typeof current!=='number' || !isFinite(current)) current=1.0;
            base=current-_liveDelta(shock.category, shock);
            if(typeof base!=='number' || !isFinite(base)) base=1.0;
            baselines[shock.category]=base;
          }
          shock.base=base;
        }

        shock.duration--;
        if(shock.duration>0){
          still.push(shock);
          return;
        }
        // 到期：这条不再计入，交给下面统一重算。
      });

      // 先把到期的摘出去，再按剩下的重算 —— 顺序很重要。
      market.pendingShocks=still;
      Object.keys(affected).forEach(function(cat){ _recompute(cat); });

      /* 缺陷 D57：**情报排期**的行情事件到期兑现。
       *
       * 以前「情报贩子」卖的是八条写死的文案 ——
       * 玩家付了 ¤50~200，拿到的却是几句 flavor，
       * 而这些 flavor 说的事（执法队突击检查、药品入市…）一件都不会发生。
       *
       * 现在情报背后是 market.forecasts 里一条**真的会兑现**的行情事件：
       *   delay 倒数到 0 → 转成一条普通冲击（和随机行情事件同一条路）
       *   → 系数真的动 → 到期精确回到基线。
       *
       * 语义：**情报说的那件事，就是这笔钱造成的**。
       * 只有买下情报才会排期（见 Core.scheduleForecast 的说明），
       * 所以行情引擎不会被白送的冲击淹掉。
       *
       * 兑现时立刻重算系数：新冲击接手的那一刻，系数就该动，
       * 否则玩家当天看到的行情板还停在旧值上。 */
      if(Array.isArray(market.forecasts) && market.forecasts.length){
        var remainingForecasts=[];
        market.forecasts.forEach(function(fc){
          if(!fc || !fc.category){ return; }
          /* 倒计时：**先减再判**。
           *   delay=0 → 本次结算就兑现（买情报的第二天，行情开始动）
           *   delay=1 → 本次结算就兑现
           *   delay=2 → 还要两次结算才兑现
           *
           * 所以「第 N 次结算兑现」= delay=N（delay=0 与 delay=1 同效，
           * 都落在第一次结算上）。
           *
           * 天数口径与商店侧的文案**必须逐字对应**：
           * 第 1 次结算发生在今天结束的时候，也就是「明天」；
           * 所以 delay=N 就是「N 天后」，delay=0 也是「明天」。
           * 见 wasteland-shop.js 的 _intelText。 */
          fc.delay--;
          if(fc.delay>0){ remainingForecasts.push(fc); return; }
          /* 到期：转成一条真正的冲击。 */
          var shock=_newShock(fc.category, fc.delta, fc.duration);
          market.pendingShocks.push(shock);
          affected[fc.category]=true;
          result.events.push({type:'market',
            text:'「'+categoryName(fc.category)+'」类物资'+(fc.delta>0?'行情看涨，':'行情看跌，')+
                 '价格系数 ×'+fc.delta.toFixed(1)+'，持续 '+fc.duration+' 天。',
            category:fc.category,coeff:fc.delta});
        });
        market.forecasts=remainingForecasts;
        Object.keys(affected).forEach(function(cat){ _recompute(cat); });
      }

      /* 断供（stockout）：同样要能回到基线。
       *
       * 原实现到期时做 max(0.8, coeff - 0.3)。但断供开始那天已经把系数
       * 直接设成了 3.0，所以到期时是 3.0 - 0.3 = 2.7 —— 回不到 1.0。
       * 于是「断供 → 恢复」之后那一类永远停在 2.7，
       * 400 天下来所有品类都被抬到 2.6~3.0，整个经济系统单向棘轮化。
       *
       * 修法：断供也走同一套基线机制。
       * 断供期间该品类的系数固定为 3.0（这是设计意图：断供就暴涨），
       * 但基线单独记下来，到期时精确还原。
       * 断供与冲击同时作用时，基线里已经含有冲击的部分，
       * 所以还原之后冲击的效果仍然保留。
       */
      Object.keys(market.stockout).forEach(function(cat){
        if(market.stockout[cat]>0){
          market.stockout[cat]--;
          if(market.stockout[cat]===0){
            result.events.push('「'+categoryName(cat)+'」类物资恢复供应。');
            var so=market.stockoutBaselines||(market.stockoutBaselines={});
            var base=so[cat];
            if(typeof base!=='number' || !isFinite(base)){
              // 旧档没有基线记录：按「基线表」还原，
              // 至少不能让它永久停在 2.7。
              base=(typeof baselines[cat]==='number' && isFinite(baselines[cat])) ? baselines[cat] : 1.0;
            }
            baselines[cat]=base;
            delete so[cat];
            // 断供期间被钉在 3.0，现在恢复成「基线 + 仍在生效的冲击」。
            // _recompute 里会检查 stockout 是否还在生效 —— 此刻已经归零，
            // 所以它会算出正确的系数。
            _recompute(cat);
          }
        }
      });

      if(Math.random()<MARKET_EVENT_CHANCE){
        var cats=Object.keys(market.coefficients);
        var cat=cats[Math.floor(Math.random()*cats.length)];
        var evType=Math.floor(Math.random()*3);
        if(evType===0){
          var dur0=_randInt(MARKET_SHOCKS.shortage.duration[0],MARKET_SHOCKS.shortage.duration[1]);
          market.pendingShocks.push(_newShock(cat, MARKET_SHOCKS.shortage.delta, dur0));
          _recompute(cat);
          result.events.push({type:'market',text:'「'+categoryName(cat)+'」类物资出现缺货，价格上涨（持续 '+dur0+' 天）。',category:cat,coeff:1.5});
        }else if(evType===1){
          var dur1=_randInt(MARKET_SHOCKS.surplus.duration[0],MARKET_SHOCKS.surplus.duration[1]);
          market.pendingShocks.push(_newShock(cat, MARKET_SHOCKS.surplus.delta, dur1));
          _recompute(cat);
          result.events.push({type:'market',text:'「'+categoryName(cat)+'」类物资大量涌入，价格暴跌（持续 '+dur1+' 天）。',category:cat,coeff:0.6});
        }else{
          var dur2=_randInt(MARKET_STOCKOUT_DURATION[0],MARKET_STOCKOUT_DURATION[1]);
          // 断供也要记住基线，到期才还原得回去。
          // 基线用和冲击同一份（baselines），这样断供与冲击并存时
          // 还原之后冲击的效果还在。
          var so2=market.stockoutBaselines||(market.stockoutBaselines={});
          if(typeof so2[cat]!=='number' || !isFinite(so2[cat])){
            var b0=baselines[cat];
            if(typeof b0!=='number' || !isFinite(b0)){
              var c0=market.coefficients[cat];
              b0=(typeof c0==='number' && isFinite(c0)) ? c0 : 1.0;
              baselines[cat]=b0;
            }
            so2[cat]=b0;
          }
          market.stockout[cat]=dur2;
          _recompute(cat);
          result.events.push({type:'market',text:'「'+categoryName(cat)+'」类物资彻底断供，价格飙升（持续 '+dur2+' 天）。',category:cat,coeff:3.0});
        }
      }
    }

    if(state.dispatches&&state.dispatches.length>0){
      state.dispatches.forEach(function(dispatch){
        if(dispatch.status==='out'){
          dispatch.daysRemaining--;
          if(dispatch.daysRemaining<=0){
            dispatch.status='returned';
            /* 缺陷 D58：委托人的标签决定这趟带回什么。
             * 派遣队伍带着 tags 走（createDispatch 存下来的），
             * 这里把它交给战利品生成器。 */
            var loot=_generateDispatchLoot(dispatch.destination,dispatch.bias||null);
            if(!state.returnedLoot)state.returnedLoot=[];
            // 标记来源：商店侧要在同一批 returnedLoot 里区分
            // 「派遣带回的」与「订购到货放不下而积压的」，否则空手而归的
            // 回滚会误删订购的货。
            loot.forEach(function(it){it.dispatchId=dispatch.id;it.origin='salvage';state.returnedLoot.push(it);});
            result.events.push('[派遣] '+dispatch.npcName+'从'+dispatch.destination+'返回，带回'+loot.length+'件物资。');
          }
        }
      });
    }

    // 这里曾经也扣一次租金，结果同一周被扣两次（core 判 day%7===0，
    // 而商店在 day++ 之后判 (day-1)%7===0，两个条件在同一次结算里都成立，
    // 实际每周扣 ¤160 而不是设计的 ¤80）。租金的唯一执行放在 shop 的结算里，
    // 那里还有声誉惩罚与拍卖刷新；core 只负责行情与天数。
    if(state.day%7===0){
      result.events.push('集装箱拍卖场次刷新，请关注本周线索。');
    }

    if(Math.random()<0.10){
      var rndEvents=[
        '情报贩子在门口转悠，或许有有价值的消息。',
        '一名拾荒者上门，想出售今日收货。',
        '执法小队经过附近街区——保持店面整洁。',
        '附近商铺发生纠纷，今日客流略有下降。',
        '有传言称某批物资即将断供，囤货需求上涨。'
      ];
      var ev=rndEvents[Math.floor(Math.random()*rndEvents.length)];
      result.events.push('[随机事件] '+ev);
    }

    /* 缺陷 D29：这一天的记事归档**不再由 core 负责**。
     *
     * 以前这里有一句 `if (state.log) { state.log.push({day:state.day, ...}) }`，
     * 但 state.log 从来没被初始化过 —— createInitialState 没有它，
     * 迁移层也没有它 —— 于是这个分支**一次都没进过**，
     * 那个「保留最近 30 天记事」的档案从头到尾是关闭的。
     *
     * 而且就算把它打开也是错的：core 在 day++ **之前**被调用，
     * 它记下的 day 还是**旧的一天**，可它产出的那些事件
     * （行情、保质期）进了商店的 todayEvents，是**新一天**的事。
     * 同一个 day 键挂着跨两天的事件，档案会对不上。
     *
     * 所以归档改由商店侧在「结束今天」这一步做 ——
     * 那才是真正的一天边界，todayEvents 也是在那时才完整的。
     * core 这一段删掉，不留半死不活的分支。 */

    return result;
  }

  function _clamp(v,lo,hi){return Math.max(lo,Math.min(hi,v));}

  /* ─── 行情冲击的剩余天数（缺陷 D83）───────────────────────────
   *
   * 界面要回答的是三个问题：
   *   ① 现在这个 ×1.50 是**涨**还是**跌**（涨=缺货，跌=涌入）；
   *   ② 它**还剩几天**（冲击会精确回到基线）；
   *   ③ 这个品类是不是**断供**中，断供还剩几天。
   *
   * 这三件事的原始数据都在 state.market 里：
   *   · pendingShocks —— 每条冲击的 category / delta / duration
   *     （duration 是**递减**的，条目里的值就是「还剩几天」）
   *   · stockout —— 断供剩余天数（>0 即断供中）
   *
   * 但让界面自己去扫这两张表，等于把「还剩几天」的算法抄到界面里 ——
   * 而抄来抄去正是 D80「界面按基准写、判定按等级算」那一族缺陷的来源。
   * 所以口径放在 core，界面只查表。
   *
   * 【纯查表，不抽随机数】—— 和 D81 的 recipeFailOutput 同一个约定：
   * 口径函数不许有副作用，PRNG 槽位不能被它挪动。
   *
   * 返回：{ byCategory: { cat: {...} }, any: bool }
   *   每个品类一条：
   *     stockout:  {days: 断供剩余天数}            （断供中才有）
   *     shocks:    [{delta, days, direction}]      （生效中的冲击，可能多条）
   *     days:      最长的一条冲击的剩余天数（没有冲击则 0）
   *     direction: 'up' | 'down' | null            （多取绝对值最大的那条）
   */
  function marketShockState(market){
    var out={byCategory:{},any:false};
    if(!market||typeof market!=='object')return out;
    var stocks=market.stockout||{};
    var shocks=Array.isArray(market.pendingShocks)?market.pendingShocks:[];
    var cats={};
    /* 先把断供收进来。断供优先于冲击（断供时系数钉在 3.0）。 */
    Object.keys(stocks).forEach(function(cat){
      var d=stocks[cat];
      if(typeof d!=='number'||!isFinite(d)||d<=0)return;
      cats[cat]={stockout:{days:Math.round(d)},shocks:[],netDelta:0};
    });
    /* 再把生效中的冲击收进来。同品类可能叠多条。 */
    shocks.forEach(function(sh){
      if(!sh||!sh.category)return;
      var days=sh.duration;
      if(typeof days!=='number'||!isFinite(days)||days<=0)return;
      var rec=cats[sh.category]||(cats[sh.category]={stockout:null,shocks:[],netDelta:0});
      var dir=sh.delta>0?'up':sh.delta<0?'down':null;
      rec.shocks.push({delta:sh.delta,days:Math.round(days),direction:dir});
      rec.netDelta+=sh.delta;
    });
    Object.keys(cats).forEach(function(cat){
      var rec=cats[cat];
      /* 「还有几天回到基准」= 断供与所有冲击里**最晚**结束的那一条。
       * 断供结束时冲击可能还在生效，所以不能只看断供的天数。 */
      var days=rec.stockout?rec.stockout.days:0;
      rec.shocks.forEach(function(sh){ if(sh.days>days)days=sh.days; });
      rec.days=days;
      /* 方向按**净效果**算：同品类叠了 +0.5 与 -0.4，净 +0.1，系数是 1.1，
       * 那就是涨 —— 不能因为某一条是负的就说它在跌。 */
      rec.direction=rec.stockout?'up':(rec.netDelta>0?'up':rec.netDelta<0?'down':null);
      /* 回到基准之后系数是多少 —— 界面要写「之后回到 ×1.00」，
       * 不能写死 1.00（基线理论上可以是别的值，钳制区间是 [0.5, 3]）。 */
      var base=(market.baselines&&typeof market.baselines[cat]==='number'&&isFinite(market.baselines[cat]))
        ? market.baselines[cat] : 1.0;
      rec.baseCoef=base;
      out.byCategory[cat]=rec;
      out.any=true;
    });
    return out;
  }

  /* ─── 存档 ────────────────────────────────────────────────────── */
  function saveGame(state){
    try{
      var json=JSON.stringify(state);
      root.localStorage&&root.localStorage.setItem(SAVE_KEY,json);
      return true;
    }catch(e){return false;}
  }

  function loadGame(){
    try{
      var raw=root.localStorage&&root.localStorage.getItem(SAVE_KEY);
      if(!raw)return null;
      var state=JSON.parse(raw);
      if(state&&state.grid&&state.grid.items){
        Object.keys(state.grid.items).forEach(function(id){
          var entry=state.grid.items[id];
          if(entry&&entry.item){
            if(!entry.item.w)entry.item.w=1;
            if(!entry.item.h)entry.item.h=1;
          }
        });
      }
      return state;
    }catch(e){return null;}
  }

  /* ─── 公开 API ──────────────────────────────────────────────────── */
  root.WastelandCore={
    VERSION: VERSION,
    ITEM_CATALOG: ITEM_CATALOG,
    QUALITY_NAMES: QUALITY_NAMES,
    QUALITY_MULT: QUALITY_MULT,
    PURITY_NAMES: PURITY_NAMES,
    PURITY_MULT: PURITY_MULT,
    ORIGIN_NAMES: ORIGIN_NAMES,
    CATEGORY_NAMES: CATEGORY_NAMES,
    BRAND_MULT: BRAND_MULT,
    BRAND_MULT_DEFAULT: BRAND_MULT_DEFAULT,
    brandMultiplier: brandMultiplier,
    /* 缺陷 D85：老化（越放越值钱）规则的**唯一**口径。
     * computePrice 用它算，界面用它显示，测试用它断言 —— 三处不许各写一份。 */
    agingMultiplier: agingMultiplier,
    AGING_RATE: AGING_RATE,
    AGING_CAP: AGING_CAP,
    AGING_CAP_DAYS: AGING_CAP_DAYS,
    categoryName: categoryName,
    /* 缺陷 D66：违禁品的**唯一**判据。
     * 其它模块（shop / npc / ui）必须来问它，不许自己抄一份 ——
     * 抄出来的判据宽度会不一样，于是出现「柜台拒收、拍卖照收」。 */
    isContraband: isContraband,
    createItem: createItem,
    createGrid: createGrid,
    canPlace: canPlace,
    place: place,
    remove: remove,
    getAt: getAt,
    rotate: rotate,
    findFreeSpot: findFreeSpot,
    /* 缺陷 D83：行情冲击的**剩余天数**口径（界面只查表，不自己扫 pendingShocks） */
    marketShockState: marketShockState,
    MARKET_EVENT_CHANCE: MARKET_EVENT_CHANCE,
    MARKET_SHOCKS: MARKET_SHOCKS,
    MARKET_STOCKOUT_DURATION: MARKET_STOCKOUT_DURATION,
    MARKET_STOCKOUT_COEF: MARKET_STOCKOUT_COEF,
    createMarketState: createMarketState,
    /* 缺陷 D57：排期一条「情报行情」。导出是为了让商店侧能排期，
     * 同时让测试能直接核对「情报说的事情真的会兑现」。 */
    scheduleForecast: scheduleForecast,
    computePrice: computePrice,
    advanceDay: advanceDay,
    createDispatch: createDispatch,
    /* 战利品生成器本身导出出来。
     *
     * 之前它是私有的，于是**测试只能自己重写一遍抽取规则**来估算收益 ——
     * 而那份重写漏掉了稀有门槛、品质区间和品质乘数，
     * 缺陷 D5（宗门遗迹没有稀有门槛）就是这么被放过去的：
     * 实现的期望值 ¤137/天，测试算出来的期望值跟它对不上，
     * 断言也就没红。
     *
     * 导出之后，经济测试可以直接调**真实的**生成器，
     * 期望值只有一个来源。改实现 → 测试立刻红。 */
    _generateDispatchLoot: _generateDispatchLoot,
    /* 缺陷 D77：档位战利品表的口径要能被界面问到。
     * 界面上要回答「这个人擅长挖药，派去近郊派得上吗」，
     * 必须能查这个档位到底出什么货。 */
    dispatchLootSpec: dispatchLootSpec,
    dispatchTierHasCategory: dispatchTierHasCategory,
    /* 缺陷 D78：品质偏移被夹住之后的**实际**区间。
     * 界面要能说出「这个人在这个档位带回的货到底是几级」，
     * 而不只是笼统的「+1 级」。 */
    dispatchQualityRange: dispatchQualityRange,
    /* 缺陷 D79：这趟带回几件 + 撞上稀有的概率。
     * 界面要能回答「这趟值不值 ¤96」，就得先能问出件数和稀有率。 */
    dispatchLootOdds: dispatchLootOdds,
    /* 缺陷 D79：稀有槽里有哪些品类 —— 判断「撞到稀有时专长还灵不灵」。 */
    dispatchRarePoolCategories: dispatchRarePoolCategories,
    MACHINE_DEFS: MACHINE_DEFS,
    MACHINE_MAX_LEVEL: MACHINE_MAX_LEVEL,
    machineZoneRows: machineZoneRows,
    RECIPE_DEFS: RECIPE_DEFS,
    machineDef: machineDef,
    recipeDef: recipeDef,
    recipeFailChance: recipeFailChance,
    /* 缺陷 D80：机器等级 → 实际失败率的查询口径（界面只查表，不自己算） */
    machineFailRates: machineFailRates,
    recipeFailRate: recipeFailRate,
    /* 缺陷 D81：成功 / 失败产物的口径（界面只查表，不自己拼） */
    recipeFailOutput: recipeFailOutput,
    recipeSuccessOutput: recipeSuccessOutput,
    createMachine: createMachine,
    createProductionJob: createProductionJob,
    resolveProduction: resolveProduction,
    canStartRecipe: canStartRecipe,
    saveGame: saveGame,
    loadGame: loadGame
  };
})(typeof window!=='undefined'?window:this);
