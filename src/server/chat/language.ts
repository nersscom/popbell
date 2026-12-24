import type { Lang } from '../../shared/api.ts';
import { LANGUAGES, type Language, languageOfTag } from '../../shared/languages.ts';

/**
 * Small words, and what people ask a shop about. Without accents, because many visitors type none. A word that several of these
 * languages have counts less, so the lists may overlap.
 */
const WORDS: Record<string, string> = {
  en: `the my your you it its this that these there how what when where which who why does do did with from have has had and or not
    can could i is are was were of for to a an in on at by if any much many long we they will would should be been am so me us
    ship shipping price cost costs buy order return refund warranty delivery please want need about more get know available`,
  de: `der die das den dem des ein eine einen einem einer ist sind und oder nicht wie was wann wo warum welche welcher welches
    kann konnen ich sie wir ihr mein meine fur mit von zu zum zur im in auf an bei nach es gibt kostet kosten viel lange dauert
    versand liefern lieferung preis kaufen bestellen bestellung ruckgabe zuruckgeben garantie haben hat wird werden auch noch man
    wenn uber aus nur mehr`,
  fr: `le la les un une des du de et est sont en que qui quoi quel quelle quels quelles comment combien quand pourquoi ou je vous
    nous votre vos mon ma mes pour avec sur dans ce cette ces il elle ne pas plus peut puis pouvez avez ai au aux par l d j c qu
    coute coutent prix livraison livrer livrez commande commander acheter retour retourner remboursement garantie delai si faire`,
  es: `el la los las un una de y o es son en que quien cual cuales como cuanto cuanta cuantos cuantas cuando donde por para con sin
    mi mis su sus tu puedo puede pueden podria hay tiene tienen tengo esta este esto al del se lo me no si muy mas cuesta cuestan
    precio envio envios enviar envian entrega pedido comprar devolver devolucion garantia`,
  'pt-BR': `o a os as um uma de do da dos das e em no na nos nas que quem qual quais como quanto quanta quantos quando onde por para
    com sem meu minha seu sua posso pode podem ha tem tenho voces voce esta este isso ao pelo se nao sim mais muito eu custa custam
    preco envio enviar frete entrega pedido comprar devolver devolucao garantia`,
  it: `il lo la i gli le un uno una di del della dei delle e o sono in nel che chi quale quali come quanto quanta quanti quando dove
    perche per con senza mio mia vostro vostra posso puo potete avete ho hai ha c ce costa costano prezzo spedizione spedire spedite
    consegna ordine ordinare comprare acquistare reso restituire rimborso garanzia non si al alla da ci anche piu se`,
  nl: `de het een en of is zijn niet van voor met op in bij naar te dat die dit deze wie wat waar wanneer hoe hoeveel welke waarom ik
    jullie je u wij we mijn kan kunnen heeft hebben kost kosten duurt lang prijs verzending verzendkosten verzenden levering leveren
    bestellen bestelling kopen retour retourneren garantie ook er wordt als om`,
  pl: `i w na z do nie jest sa to sie czy jak ile kiedy gdzie dlaczego jaki jaka jakie ktory moge mozna mam macie dla od po za o ze
    kosztuje kosztuja cena koszt wysylka wysylki dostawa dostawy zamowienie kupic zamowic zwrot zwrocic gwarancja przez ten ta te co
    trwa dni`,
  tr: `ve veya bir bu ne nasil nedir mi mu icin ile var yok kac hangi nerede nereden zaman ben siz benim daha cok kadar fiyat fiyati
    kargo teslimat siparis iade garanti satin almak alabilir miyim misiniz musunuz sure suresi gun ucret ucreti olur`,
  vi: `la co khong bao nhieu gi nao khi dau nhu cua va cho toi ban minh duoc nay cac nhung mot gia mua hang giao van chuyen phi hanh
    doi tra thoi gian mat lau voi trong den bi thi`,
  id: `dan yang di ke dari untuk dengan ini itu apa apakah berapa kapan mana dimana bagaimana kenapa mengapa saya kami anda bisa dapat
    tidak ada adalah harga harganya biaya ongkos kirim pengiriman pesan pesanan beli membeli garansi pengembalian lama hari akan atau
    jika`,
};

/** Word → how much it says for each language. */
const EVIDENCE = new Map<string, Map<string, number>>();
for (const [code, words] of Object.entries(WORDS)) {
  for (const word of words.trim().split(/\s+/)) {
    const codes = EVIDENCE.get(word) ?? new Map();
    codes.set(code, 0);
    EVIDENCE.set(word, codes);
  }
}
for (const codes of EVIDENCE.values()) for (const code of codes.keys()) codes.set(code, 1 / codes.size);

/** Letters that hardly any other language in the list has, in words that are no names. */
const LETTERS: [code: string, letters: RegExp, weight: number][] = [
  ['es', /[ñ¿¡]/, 1],
  ['de', /ß/, 1],
  ['de', /[äöü]/, 0.4],
  ['pl', /[ąęłńśźż]/, 1],
  ['tr', /[ğış]/, 1],
  ['pt-BR', /[ãõ]/, 0.6],
  ['fr', /[œêûî]/, 0.4],
];
/** With a horn, a hook above, a dot below, or a mark on another mark. */
const VIETNAMESE = /[ơưảẻỉỏủỷạẹịọụỵấầẩẫậắằẳẵặếềểễệốồổỗộớờởỡợứừửữự]/;

/** Letters of Nordic, Baltic, Czech, Hungarian and other languages that are not in the list. */
const UNLISTED = /[åøæőűțșřěůčāēīūėųþð]/;

const fold = (word: string) =>
  word.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd').replace(/ł/g, 'l').replace(/ı/g, 'i');

const ENOUGH = 1;
/** So many words are a sentence, also when no list knows any of them. */
const SENTENCE_WORDS = 3;

function latin(text: string, tag: Language | null): { found: Language | 'other' | null; score: number } {
  const isShouted = !/\p{Ll}/u.test(text);
  const words = (text.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).filter(
    (word) => /^\p{Script=Latin}/u.test(word) && !/\p{N}/u.test(word),
  );
  // Names have capitals: "Gulu Roast", "USB". The first word of a sentence has one as well, so it counts beside small ones.
  const small = words.filter((word) => isShouted || /^\p{Ll}/u.test(word));
  const long = (list: string[]) => list.filter((word) => word.length > 1).length;
  const isFirst = (word: string) => word === words[0] && /^\p{Lu}\p{Ll}/u.test(word) && long(small) > 0;
  const scores = new Map<string, number>();
  let known = 0;
  for (const word of new Set(words)) {
    if (!small.includes(word) && !isFirst(word)) continue;
    const codes = EVIDENCE.get(fold(word.toLowerCase()));
    if (!codes) continue;
    known++;
    for (const [code, weight] of codes) scores.set(code, (scores.get(code) ?? 0) + weight);
  }
  const plain = small.join(' ').toLowerCase().normalize('NFC');
  const sentence = long(small) + (words[0] && isFirst(words[0]) ? 1 : 0);
  const isVietnamese = VIETNAMESE.test(plain);
  // "ă" alone is Romanian.
  if (UNLISTED.test(plain) || (!isVietnamese && plain.includes('ă')))
    return { found: sentence >= 2 ? 'other' : null, score: 0 };
  if (isVietnamese) scores.set('vi', (scores.get('vi') ?? 0) + 2);
  const letters = `${plain}${/[¿¡]/.exec(text)?.[0] ?? ''}`;
  for (const [code, pattern, weight] of LETTERS) {
    if (!pattern.test(letters)) continue;
    scores.set(code, (scores.get(code) ?? 0) + weight);
  }
  const [first, second] = [...scores].sort(([, a], [, b]) => b - a);
  const isClear = first && first[1] >= ENOUGH && first[1] > (second?.[1] ?? 0) + 0.01;
  // A few small words of a language that is not in the list look like one that is.
  const isKnown = known * 4 >= words.length;
  if (isClear && long(words) >= 2 && (isKnown || isVietnamese)) {
    return { found: byCode(first[0]), score: first[1] };
  }
  // "como", "no" and "para" are Spanish and Portuguese.
  const even = first ? [...scores].filter(([, score]) => score > first[1] - 0.01).map(([code]) => code) : [];
  if (tag && isKnown && first && first[1] >= ENOUGH / 2 && even.includes(tag.code))
    return { found: tag, score: 0 };
  return { found: !isShouted && sentence >= SENTENCE_WORDS ? 'other' : null, score: 0 };
}

/** Traditional and simplified forms, in pairs. */
const FORMS =
  '這这個个們们嗎吗麼么為为與与會会時时間间過过還还運运費费價价錢钱買买賣卖貨货單单訂订購购發发開开關关給给說说話话問问題题電电郵邮網网頁页' +
  '機机產产種种類类際际國国優优員员號号碼码聯联絡络換换壞坏損损責责條条線线實实體体點点務务無无難难應应該该當当樣样幾几歲岁來来從从對对' +
  '選选擇择質质檢检證证書书標标準准廣广灣湾備备學学車车門门東东長长見见觀观現现經经驗验總总計计數数據据統统維维續续約约細细組组織织認认' +
  '識识讓让請请諮咨詢询評评論论議议調调謝谢譯译護护變变賠赔償偿輕轻軟软轉转輸输達达遠远適适邊边鎖锁錄录鍵键鐘钟閱阅隨随雙双雖虽離离雲云' +
  '順顺須须預预領领頭头顏颜顯显飛飞飯饭館馆馬马後后裡里寫写將将師师帳账掛挂試试貴贵銷销連连進进週周術术規规設设許许負负資资載载辦办級级';
const TRADITIONAL = new Set([...FORMS].filter((_, i) => i % 2 === 0));
const SIMPLIFIED = new Set([...FORMS].filter((_, i) => i % 2 === 1));
/** Written in traditional texts as well, as "皇后", "公里" and "一周". */
for (const both of '后里周准咨') SIMPLIFIED.delete(both);
/** Of the simplified forms, those that Japanese uses too. */
const JAPANESE = new Set('国会来当点学与号体数双写将');

function chinese(text: string, tag: Language | null): Language {
  const chars = [...text];
  const simplified = chars.filter((char) => SIMPLIFIED.has(char));
  if (tag?.code === 'ja' && simplified.every((char) => JAPANESE.has(char))) return tag;
  const traditional = chars.filter((char) => TRADITIONAL.has(char)).length;
  if (traditional !== simplified.length) {
    return byCode(traditional > simplified.length ? 'zh-Hant' : 'zh-Hans');
  }
  return tag?.code.startsWith('zh') ? tag : byCode('zh-Hans');
}

const RUSSIAN =
  /[ыэё]|(?<!\p{L})(сколько|что|где|когда|можно|есть|это|или|цена|доставка|гарантия|стоит|купить|какой|какая|какие)(?!\p{L})/iu;
const PERSIAN_OR_URDU = /[پچژگکیٹڈڑںےہ]/;

function cyrillic(text: string, tag: Language | null): Language | 'other' {
  if (/[ђјљњћџѓќўәғқңөұүһ]/i.test(text)) return 'other';
  if (/[іїєґ]/i.test(text)) return byCode('uk');
  if (RUSSIAN.test(text)) return byCode('ru');
  if (tag?.code === 'ru' || tag?.code === 'uk') return tag;
  return (text.match(/\p{Script=Cyrillic}{2,}/gu)?.length ?? 0) >= SENTENCE_WORDS ? 'other' : byCode('ru');
}

const byCode = (code: string): Language => LANGUAGES.find((entry) => entry.code === code)!;
const count = (text: string, letters: RegExp) => text.match(letters)?.length ?? 0;

/**
 * The language that a text shows. "other": a sentence in none of LANGUAGES. Null: it shows none, as "G2", "iPhone 15" or a name.
 * `tag` settles what the text leaves open between two languages.
 */
export function languageIn(text: string, tag: Language | null = null): Language | 'other' | null {
  const read = latin(text, tag);
  const han = count(text, /\p{Script=Han}/gu);
  const kana = count(text, /[\p{Script=Hiragana}\p{Script=Katakana}]/gu);
  const hangul = count(text, /\p{Script=Hangul}/gu);
  const words = count(text, /\p{Script=Latin}{2,}/gu);
  const foreign = count(text, /(?!\p{Script=Latin})\p{L}[\p{L}\p{M}]*/gu);
  // An English sentence may name a Chinese product.
  if (read.score >= 2 && words >= SENTENCE_WORDS && words * 2 > han + kana + hangul && words > foreign) {
    return read.found;
  }
  if (hangul > han) return byCode('ko');
  // "の" is popular on Chinese signs.
  if (
    kana > 0 &&
    (kana * 3 >= han || ![...text].some((char) => SIMPLIFIED.has(char) && !JAPANESE.has(char)))
  ) {
    return byCode('ja');
  }
  if (han > 0) return chinese(text, tag);
  if (/\p{Script=Cyrillic}{2}/u.test(text)) return cyrillic(text, tag);
  if (/\p{Script=Arabic}{2}/u.test(text)) return PERSIAN_OR_URDU.test(text) ? 'other' : byCode('ar');
  if (/\p{Script=Hebrew}{2}/u.test(text)) return byCode('he');
  if (/\p{Script=Thai}{2}/u.test(text)) return byCode('th');
  return foreign > 0 && !read.found ? 'other' : read.found;
}

/**
 * For "Reply in …": named outright, because models tend to answer in the language of the material. The visitor's own choice, a
 * clear question, what they wrote before, and then the language of the window.
 */
export function answerLanguage(
  question: string,
  { tag, chosen = false, before = [] }: { tag: string; chosen?: boolean; before?: string[] },
): string {
  const window = languageOfTag(tag);
  if (chosen && window) return window.english;
  const asked = languageIn(question, window);
  if (asked === 'other') return 'the language in which the question below is written';
  if (asked) return asked.english;
  for (const text of before.toReversed()) {
    const earlier = languageIn(text, window);
    if (earlier === 'other') return 'the language in which the visitor has written before';
    if (earlier) return earlier.english;
  }
  return window?.english ?? 'English';
}

/** True when passages were found, but none of them in the language of the question. Undecided cases count as the same language. */
export function isInAnotherLanguage(question: string, tag: string, passages: string[]): boolean {
  const asked = languageIn(question, languageOfTag(tag));
  if (!asked) return false;
  const found = passages.map((text) => languageIn(text)).filter((language) => language !== null);
  return found.length > 0 && !found.includes(asked);
}

/** Of the two languages that the words of the server itself exist in. */
export const langOfTag = (tag: unknown): Lang =>
  languageOfTag(tag)?.code.startsWith('zh') === true ? 'zh' : 'en';
