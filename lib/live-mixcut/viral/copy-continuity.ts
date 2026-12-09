/**
 * 后文连贯验稿：只看「口播＋紧接的后文」接不接得上。
 *
 * 纯函数：不读数据库、不调模型、不碰文件。输入是切好行的审脚本表行，
 * 输出带行号和原因的问题，供写稿的硬门禁、局部修补和审脚本表黄标共用。
 *
 * 判断口径：
 * - 提问句（问号收尾，或带「为什么/怎么/什么/哪/谁/多少/是不是/能不能」等问法）
 *   后面的那一句要回答它：同一话题词、明确的回答词，或直接演示给观众看；
 * - 口播的陈述句后面的那一句要解释或演示它：承接词、同一话题词或动作演示；
 * - 行动引导属于收尾，不按断裂算；不是口播的普通陈述不套用承接检查；
 *   末句提问没有后文、空行都跳过，避免拿观众听不到的内容误判。
 */
import type { ViralCopyLine } from './planner-types.ts';

/** 连贯验稿的口径版本；判断规则变了就换版本号，旧提示词缓存随之失效。 */
export const VIRAL_CONTINUITY_VERSION = 'viral-copy-continuity/1';

export type ViralCopyContinuityKind = 'question_unanswered' | 'statement_unexplained';

/** 一处接不上的地方；行号沿用切行后的 ViralCopyLine.index（从 1 数）。 */
export interface ViralCopyContinuityIssue {
  /** 出问题的这一行行号。 */
  lineIndex: number;
  /** 紧接的下一行行号；没有下一行时为 null。 */
  nextLineIndex: number | null;
  kind: ViralCopyContinuityKind;
  /** 出问题的这一句原样。 */
  text: string;
  /** 紧接的下一句原样。 */
  nextText: string;
  /** 带行号和原因的整句说明，直接进黄标、warnings 和修补提示词。 */
  message: string;
}

/** 参与判断的最小行字段：切行后的审表行天然满足。 */
export type ViralContinuityLine = Pick<ViralCopyLine, 'index' | 'text' | 'paragraph' | 'isVoiceOver'>;

const normalize = (value: string): string => String(value ?? '').normalize('NFKC').trim();
const short = (value: string, limit = 24): string => {
  const text = normalize(value);
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
};

const QUESTION_MARK = /[?？]\s*$/;
/** 常见问法。宁可放宽识别，由后文是否接得住来判断。 */
const QUESTION_TERM = /(为什么|为啥|怎么|怎样|怎么样|什么|啥|哪个|哪款|哪些|哪里|哪儿|谁|多少|多久|多大|多高|多长|多重|多远|是不是|能不能|要不要|有没有|会不会|可不可以|行不行|对不对|好不好|值不值)/;
/** 这些词里的问法只是陈述的一部分，不算提问。 */
const NOT_QUESTION = /(没什么|不管什么|无论什么|任何什么|什么都|什么也|不怎么|不怎么样|什么的|没什么两样)/;

/** 是不是提问句：问号收尾，或带有明确的问法。 */
export function isQuestionSentence(text: string): boolean {
  const value = normalize(text);
  if (!value) return false;
  if (QUESTION_MARK.test(value)) return true;
  if (NOT_QUESTION.test(value)) return false;
  return QUESTION_TERM.test(value);
}

/** 明确的回答词：后文直接用因果、答案、做法接住提问。 */
const ANSWER_MARKER = /(因为|所以|原因是|答案是|秘诀|关键|靠的是|看的是|得看|就看|主要是|方法是|做法是|源于|来自|用了|用的|采用|才|就是|正是|全靠|离不开|取决于)/;

/** 承接词：陈述之后继续往下说，不是另起一个话题。 */
const CONNECTOR = /(因为|所以|因此|其实|比如|例如|就像|你看|这样|这里|这个|这张|这种|这些|这|那|它|其|也|还|就|才|都|更|又|再|而且|并且|另外|然后|接着|同时|只要|如果|要是|哪怕|虽然|但是|不过|关键|主要|直接|平时|日常|一下|先|最后|本身|整个|整张)/;

/** 演示动作：后面真的做给观众看，也算回答了提问/解释了陈述。 */
const DEMO_MARKER = /(看|翻|坐|摸|试|展示|靠近|打开|拉开|按下|对比|压|低|抬|靠|躺|敲|刮|擦|闻|听|拉|推|转|抬起|放下)/;

/** 行动引导：口播后面直接收尾，属于结构安排，不按断裂算。 */
const CTA_TEXT = /(点下方|点击|链接|下单|拍下|入手|加购|收藏|购买|上车|带回家|小黄车)/;
const isCtaLine = (line: ViralContinuityLine): boolean =>
  line.paragraph === 'cta' || CTA_TEXT.test(normalize(line.text));

/** 只用于话题重合判断的常见双字组合；语气词和套话不算话题。 */
const STOP_BIGRAMS: ReadonlySet<string> = new Set([
  '我们', '你们', '他们', '她们', '它们', '咱们', '自己', '这个', '那个', '这种', '那种', '这些', '那些',
  '什么', '怎么', '为什么', '为啥', '是不', '不是', '可以', '就是', '还是', '没有', '一个', '一些', '一点',
  '很多', '时候', '现在', '今天', '真的', '已经', '出来', '起来', '下来', '上来', '这里', '那里', '这样',
  '那样', '有点', '非常', '特别', '直接', '其实', '所以', '因为', '但是', '不过', '而且', '然后', '如果',
  '要是', '虽然', '只要', '都是', '也是', '还有', '看到', '看着', '觉得', '知道', '需要', '想要', '让你',
  '给你', '你的', '我的', '他的', '她的', '它的', '大家', '到底', '一样', '本身', '整个', '多少', '多大',
  '多高', '多久', '什么', '第一', '第二', '最后', '一下', '之后', '之前', '的时', '的话',
]);

/** 有区分度的话题字：同一类材质、部位、动作，单字重合也算同一话题。 */
const TOPIC_CHAR = /[猫狗皮布木棉麻靠坐躺卧腰颈肩头脚腿臂手背宽高长深厚硬软弹滑糙纹色款型厅室家床柜桌椅垫枕包边角缝线钉胶漆蜡]/;

function topicBigrams(text: string): Set<string> {
  const chinese = normalize(text).replace(/[^\u3400-\u4dbf\u4e00-\u9fff]/g, ' ').trim();
  const tokens = new Set<string>();
  for (const run of chinese.split(/\s+/)) {
    if (run.length < 2) continue;
    for (let index = 0; index + 2 <= run.length; index += 1) {
      const bigram = run.slice(index, index + 2);
      if (!STOP_BIGRAMS.has(bigram)) tokens.add(bigram);
    }
  }
  return tokens;
}

/** 两句是不是在说同一个话题：双字组合或具体话题字重合。 */
export function sharesTopic(left: string, right: string): boolean {
  const a = topicBigrams(left);
  const b = topicBigrams(right);
  for (const token of a) if (b.has(token)) return true;
  const chars = new Set([...normalize(left)].filter(char => TOPIC_CHAR.test(char)));
  return [...normalize(right)].some(char => chars.has(char));
}

/** 后文有没有把上一句接住：同一话题、承接词或动作演示。 */
function followsOn(previous: string, next: string): boolean {
  return sharesTopic(previous, next) || CONNECTOR.test(normalize(next)) || DEMO_MARKER.test(normalize(next));
}

/** 提问后面接的是同一条痛点的展开（怕什么、卡在哪），也算把问题接住了。 */
const PAIN_MARKER = /(怕|担心|顾虑|不敢|难|麻烦|纠结|后悔|卡在|一直)/;

/** 后文有没有回答提问：同一话题、明确回答词、直接演示，或把这条痛点展开。 */
function answersQuestion(question: string, next: string): boolean {
  const text = normalize(next);
  return sharesTopic(question, next) || ANSWER_MARKER.test(text) || DEMO_MARKER.test(text)
    || PAIN_MARKER.test(text);
}

/**
 * 检查一段切好行的文案。只看出问题的那一行和紧接的下一行；
 * 返回的问题按行号从前往后排列，同一种断裂只报一次。
 */
export function checkViralCopyContinuity(lines: readonly ViralContinuityLine[]): ViralCopyContinuityIssue[] {
  const issues: ViralCopyContinuityIssue[] = [];
  const ordered = lines.filter(line => normalize(line.text));
  for (const [position, line] of ordered.entries()) {
    const next = ordered[position + 1];
    if (!next) continue;
    const text = normalize(line.text);
    const nextText = normalize(next.text);
    if (isQuestionSentence(text)) {
      if (isQuestionSentence(nextText)) {
        issues.push({
          lineIndex: line.index,
          nextLineIndex: next.index,
          kind: 'question_unanswered',
          text,
          nextText,
          message: `第 ${line.index} 行「${short(text)}」提问后，第 ${next.index} 行「${short(nextText)}」没有回答它，而是又抛出一个问题`,
        });
        continue;
      }
      if (answersQuestion(text, nextText)) continue;
      issues.push({
        lineIndex: line.index,
        nextLineIndex: next.index,
        kind: 'question_unanswered',
        text,
        nextText,
        message: `第 ${line.index} 行「${short(text)}」提问后，第 ${next.index} 行「${short(nextText)}」没有回答这个问题`,
      });
      continue;
    }
    // 陈述检查只针对口播：普通配音的下句是并列展开，不要求逐句承接。
    if (!line.isVoiceOver || isCtaLine(next)) continue;
    if (isQuestionSentence(nextText) && !sharesTopic(text, nextText)) {
      issues.push({
        lineIndex: line.index,
        nextLineIndex: next.index,
        kind: 'statement_unexplained',
        text,
        nextText,
        message: `第 ${line.index} 行口播「${short(text)}」讲完就转到第 ${next.index} 行的问题「${short(nextText)}」，中间没有解释或演示`,
      });
      continue;
    }
    if (followsOn(text, nextText)) continue;
    issues.push({
      lineIndex: line.index,
      nextLineIndex: next.index,
      kind: 'statement_unexplained',
      text,
      nextText,
      message: `第 ${line.index} 行口播「${short(text)}」之后，第 ${next.index} 行「${short(nextText)}」没有解释或演示这句话`,
    });
  }
  return issues;
}
