/**
 * 24 条固定样本集（工单 01 表格的机器可读版本）。
 *
 * 表列时长合计 204.25 秒，与工单一致；`listedDurationSec` 只作对照，
 * 真实时长一律以 ffprobe 实测为准（见 manifest.mjs）。
 *
 * 目录只读：任何代码都不得写、复制、移动或改名这些文件。
 */

export const G_GROUP_DIR = 'G:\\2026\\20260123-UY1X-柜子-uki\\素材';
export const P_GROUP_DIR = 'P:\\06 品牌部\\14 X美工策划盘\\【16】内容摄制组\\【2】2026年\\【1】项目\\【6】AI项目\\【5】1品多条实拍测试\\XM1A-抖音合拍项目\\素材预处理';

/**
 * @typedef {{
 *   id: string,
 *   group: 'A' | 'B' | 'C',
 *   groupLabel: string,
 *   directory: string,
 *   fileName: string,
 *   listedSizeMib: number,
 *   listedDurationSec: number,
 *   listedSpec: string,
 *   listedAudio: '有' | '未列',
 *   focus: string,
 *   plannedLine: string | null,
 *   speechExpected: boolean,
 *   commandExpected: boolean,
 * }} Sample
 */

/** @type {readonly Sample[]} */
export const SAMPLES = Object.freeze([
  // ── A 组：无拍摄口令实拍素材（10 条，测本机稳态定边界 + 零误报口令）──
  {
    id: 'G01', group: 'A', groupLabel: 'A 组·无拍摄口令',
    directory: G_GROUP_DIR, fileName: '2026_01_23_15_34_IMG_9255.MP4',
    listedSizeMib: 35.4, listedDurationSec: 9.20, listedSpec: '3840×2160 HEVC', listedAudio: '有',
    focus: '常规中长镜头', plannedLine: null, speechExpected: false, commandExpected: false,
  },
  {
    id: 'G02', group: 'A', groupLabel: 'A 组·无拍摄口令',
    directory: G_GROUP_DIR, fileName: '2026_01_23_15_37_IMG_9267.MP4',
    listedSizeMib: 33.1, listedDurationSec: 8.62, listedSpec: '3840×2160 HEVC', listedAudio: '有',
    focus: '常规镜头', plannedLine: null, speechExpected: false, commandExpected: false,
  },
  {
    id: 'G03', group: 'A', groupLabel: 'A 组·无拍摄口令',
    directory: G_GROUP_DIR, fileName: '2026_01_23_15_41_IMG_9280.MP4',
    listedSizeMib: 29.8, listedDurationSec: 7.66, listedSpec: '3840×2160 HEVC', listedAudio: '有',
    focus: '常规镜头', plannedLine: null, speechExpected: false, commandExpected: false,
  },
  {
    id: 'G04', group: 'A', groupLabel: 'A 组·无拍摄口令',
    directory: G_GROUP_DIR, fileName: '2026_01_23_15_57_IMG_9293.MP4',
    listedSizeMib: 27.0, listedDurationSec: 7.10, listedSpec: '3840×2160 HEVC', listedAudio: '有',
    focus: '常规镜头', plannedLine: null, speechExpected: false, commandExpected: false,
  },
  {
    id: 'G05', group: 'A', groupLabel: 'A 组·无拍摄口令',
    directory: G_GROUP_DIR, fileName: '2026_01_23_16_13_IMG_9307.MP4',
    listedSizeMib: 27.5, listedDurationSec: 7.16, listedSpec: '3840×2160 HEVC', listedAudio: '有',
    focus: '常规镜头', plannedLine: null, speechExpected: false, commandExpected: false,
  },
  {
    id: 'G06', group: 'A', groupLabel: 'A 组·无拍摄口令',
    directory: G_GROUP_DIR, fileName: '2026_01_23_16_35_IMG_9323.MP4',
    listedSizeMib: 38.4, listedDurationSec: 9.75, listedSpec: '3840×2160 HEVC', listedAudio: '有',
    focus: '中长镜头', plannedLine: null, speechExpected: false, commandExpected: false,
  },
  {
    id: 'G07', group: 'A', groupLabel: 'A 组·无拍摄口令',
    directory: G_GROUP_DIR, fileName: '2026_01_23_16_45_IMG_9337.MP4',
    listedSizeMib: 22.5, listedDurationSec: 5.98, listedSpec: '3840×2160 HEVC', listedAudio: '有',
    focus: '偏短镜头（验证不过裁至不足 13 帧）', plannedLine: null, speechExpected: false, commandExpected: false,
  },
  {
    id: 'G08', group: 'A', groupLabel: 'A 组·无拍摄口令',
    directory: G_GROUP_DIR, fileName: '2026_01_23_16_56_IMG_9350.MP4',
    listedSizeMib: 32.1, listedDurationSec: 8.30, listedSpec: '3840×2160 HEVC', listedAudio: '有',
    focus: '常规镜头', plannedLine: null, speechExpected: false, commandExpected: false,
  },
  {
    id: 'G09', group: 'A', groupLabel: 'A 组·无拍摄口令',
    directory: G_GROUP_DIR, fileName: '2026_01_23_17_01_IMG_9365.MP4',
    listedSizeMib: 26.9, listedDurationSec: 7.06, listedSpec: '3840×2160 HEVC', listedAudio: '有',
    focus: '常规镜头', plannedLine: null, speechExpected: false, commandExpected: false,
  },
  {
    id: 'G10', group: 'A', groupLabel: 'A 组·无拍摄口令',
    directory: G_GROUP_DIR, fileName: '2026_01_23_17_13_IMG_9380.MP4',
    listedSizeMib: 74.7, listedDurationSec: 19.18, listedSpec: '3840×2160 HEVC', listedAudio: '有',
    focus: '较长镜头（测多段变化与结尾撤镜）', plannedLine: null, speechExpected: false, commandExpected: false,
  },

  // ── B 组：带「321走」等现场口令的非口播镜头（8 条，测口令切分 + 各类高难画面）──
  {
    id: 'P01', group: 'B', groupLabel: 'B 组·现场口令非口播',
    directory: P_GROUP_DIR, fileName: '100_XM1A_1.8m-胡桃楸_体验过程有验证_人物体验_中_女模单人在床上蹦跳_棚拍.MP4',
    listedSizeMib: 192.3, listedDurationSec: 6.72, listedSpec: '3840×2160 H.264', listedAudio: '未列',
    focus: '棚拍人物大幅动作（防误判画面晃动）', plannedLine: null, speechExpected: false, commandExpected: true,
  },
  {
    id: 'P02', group: 'B', groupLabel: 'B 组·现场口令非口播',
    directory: P_GROUP_DIR, fileName: '108_XM1A_1.8m-胡桃楸_卖点过程验证_产品卖点展示(无人)_特写_防刮蹭-用刀叉剐蹭不留痕_实拍.MP4',
    listedSizeMib: 192.3, listedDurationSec: 6.72, listedSpec: '3840×2160 H.264', listedAudio: '未列',
    focus: '无人特写快动作', plannedLine: null, speechExpected: false, commandExpected: true,
  },
  {
    id: 'P03', group: 'B', groupLabel: 'B 组·现场口令非口播',
    directory: P_GROUP_DIR, fileName: '112_XM1A_1.8m-胡桃楸_卖点过程验证_产品卖点展示(无人)_特写_用力拳捶靠包，靠包凹陷后回弹_实拍.MP4',
    listedSizeMib: 256.3, listedDurationSec: 9.12, listedSpec: '3840×2160 H.264', listedAudio: '未列',
    focus: '无人特写强动作冲击', plannedLine: null, speechExpected: false, commandExpected: true,
  },
  {
    id: 'P04', group: 'B', groupLabel: 'B 组·现场口令非口播',
    directory: P_GROUP_DIR, fileName: '115_XM1A_1.8m-胡桃楸_卖点过程验证_产品卖点展示(无人)_特写_湿巾擦拭皮面污渍，一擦即净_实拍.MP4',
    listedSizeMib: 192.3, listedDurationSec: 6.24, listedSpec: '3840×2160 H.264', listedAudio: '未列',
    focus: '手部局部移动特写', plannedLine: null, speechExpected: false, commandExpected: true,
  },
  {
    id: 'P05', group: 'B', groupLabel: 'B 组·现场口令非口播',
    directory: P_GROUP_DIR, fileName: '117_XM1A_1.8m-胡桃楸_体验过程有验证_人物体验_中_模特斜侧近景放松后靠在软包上_实拍.MP4',
    listedSizeMib: 192.3, listedDurationSec: 6.72, listedSpec: '3840×2160 H.264', listedAudio: '未列',
    focus: '人物准备→放松表演（检验三脚架人像盲区）', plannedLine: null, speechExpected: false, commandExpected: true,
  },
  {
    id: 'P06', group: 'B', groupLabel: 'B 组·现场口令非口播',
    directory: P_GROUP_DIR, fileName: '118_XM1A_1.8m-胡桃楸_氛围开头_人物体验_中_模特正面近景躺着看书盖脸_实拍.MP4',
    listedSizeMib: 256.3, listedDurationSec: 7.68, listedSpec: '3840×2160 H.264', listedAudio: '未列',
    focus: '氛围开头人物状态', plannedLine: null, speechExpected: false, commandExpected: true,
  },
  {
    id: 'P07', group: 'B', groupLabel: 'B 组·现场口令非口播',
    directory: P_GROUP_DIR, fileName: '121_XM1A_1.8m-胡桃楸_痛点开头_钩子开头_近_四块木料小样在桌面一字排开，镜头从左侧横移扫过五块样板停在中间_实拍.MP4',
    listedSizeMib: 256.3, listedDurationSec: 7.68, listedSpec: '3840×2160 H.264', listedAudio: '未列',
    focus: '有意平稳横移运镜（验证不误裁正常运镜）', plannedLine: null, speechExpected: false, commandExpected: true,
  },
  {
    id: 'P08', group: 'B', groupLabel: 'B 组·现场口令非口播',
    directory: P_GROUP_DIR, fileName: '125_XM1A_1.8m-胡桃楸_卖点过程验证_产品卖点展示(无人)_近_水珠滴在木面滚落成珠不渗入.MP4',
    listedSizeMib: 448.3, listedDurationSec: 22.08, listedSpec: '3840×2160 H.264', listedAudio: '未列',
    focus: '22 秒长镜头微观变化', plannedLine: null, speechExpected: false, commandExpected: true,
  },

  // ── C 组：带「321走」等现场口令的棚拍口播镜头（6 条）──
  {
    id: 'V01', group: 'C', groupLabel: 'C 组·现场口令口播',
    directory: P_GROUP_DIR, fileName: '182_XM1A_1.8m-胡桃楸_口播开头_通用口播_中_真人站床旁口播-先别急着看款式，买新床第一件事看木材_棚拍.MP4',
    listedSizeMib: 192.3, listedDurationSec: 6.72, listedSpec: '3840×2160 H.264', listedAudio: '未列',
    focus: '口播字准度、专词/数字与字级时间对齐',
    plannedLine: '先别急着看款式，买新床第一件事看木材', speechExpected: true, commandExpected: true,
  },
  {
    id: 'V02', group: 'C', groupLabel: 'C 组·现场口令口播',
    directory: P_GROUP_DIR, fileName: '184_XM1A_1.8m-胡桃楸_口播开头_通用口播_中_真人站床旁口播-都叫黑胡桃，价差还挺大，先别急着下单_棚拍.MP4',
    listedSizeMib: 192.3, listedDurationSec: 6.72, listedSpec: '3840×2160 H.264', listedAudio: '未列',
    focus: '口播字准度、专词/数字与字级时间对齐',
    plannedLine: '都叫黑胡桃，价差还挺大，先别急着下单', speechExpected: true, commandExpected: true,
  },
  {
    id: 'V03', group: 'C', groupLabel: 'C 组·现场口令口播',
    directory: P_GROUP_DIR, fileName: '185_XM1A_1.8m-胡桃楸_口播开头_通用口播_中_真人站床旁口播-胡桃楸和黑胡桃到底差在哪？我拿两块木样给你看_棚拍.MP4',
    listedSizeMib: 192.3, listedDurationSec: 6.72, listedSpec: '3840×2160 H.264', listedAudio: '未列',
    focus: '口播字准度、专词/数字与字级时间对齐',
    plannedLine: '胡桃楸和黑胡桃到底差在哪？我拿两块木样给你看', speechExpected: true, commandExpected: true,
  },
  {
    id: 'V04', group: 'C', groupLabel: 'C 组·现场口令口播',
    directory: P_GROUP_DIR, fileName: '186_XM1A_1.8m-胡桃楸_口播开头_通用口播_中_真人站床旁口播-买实木床最怕一句话：这是实木。你得追问一句是不是贴皮_棚拍.MP4',
    listedSizeMib: 256.3, listedDurationSec: 8.16, listedSpec: '3840×2160 H.264', listedAudio: '未列',
    focus: '口播字准度、专词/数字与字级时间对齐',
    plannedLine: '买实木床最怕一句话：这是实木。你得追问一句是不是贴皮', speechExpected: true, commandExpected: true,
  },
  {
    id: 'V05', group: 'C', groupLabel: 'C 组·现场口令口播',
    directory: P_GROUP_DIR, fileName: '189_XM1A_1.8m-胡桃楸_口播开头_通用口播_中_真人站床旁口播-1米5还是1米8？买实木床千万别无脑贪大_棚拍.MP4',
    listedSizeMib: 192.3, listedDurationSec: 6.24, listedSpec: '3840×2160 H.264', listedAudio: '未列',
    focus: '口播字准度、数字（1米5/1米8）与字级时间对齐',
    plannedLine: '1米5还是1米8？买实木床千万别无脑贪大', speechExpected: true, commandExpected: true,
  },
  {
    id: 'V06', group: 'C', groupLabel: 'C 组·现场口令口播',
    directory: P_GROUP_DIR, fileName: '191_XM1A_1.8m-胡桃楸_口播开头_通用口播_中_真人站床旁口播-像这样一款真皮加实木的床，你们当地是不是要七八千_棚拍.MP4',
    listedSizeMib: 192.3, listedDurationSec: 6.72, listedSpec: '3840×2160 H.264', listedAudio: '未列',
    focus: '口播字准度、专词/数字与字级时间对齐',
    plannedLine: '像这样一款真皮加实木的床，你们当地是不是要七八千', speechExpected: true, commandExpected: true,
  },
]);

/** 表列时长合计（秒）；工单写的是 204.25。 */
export const LISTED_TOTAL_SEC = 204.25;

/** 专词表：口播里出现就必须读对的行业词。数字差错另算。 */
export const DOMAIN_TERMS = Object.freeze([
  '胡桃楸', '黑胡桃', '实木', '贴皮', '真皮', '靠包', '软包', '木料', '木样', '样板',
  '款式', '木材', '价差', '下单', '贪大', '无脑', '床',
]);

/** @param {string} id */
export function sampleById(id) {
  const found = SAMPLES.find(sample => sample.id === id);
  if (!found) throw new Error(`未知样本编号：${id}`);
  return found;
}

/** @param {Sample} sample */
export function samplePath(sample) {
  return `${sample.directory}\\${sample.fileName}`;
}

export function groupSamples(group) {
  return SAMPLES.filter(sample => sample.group === group);
}
