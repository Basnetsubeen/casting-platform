import { languageOf } from "./language.js";

// A language is a display preference. Never derive it from a name, nationality, IP or hotel address.
const greetings = new Map<string, [string, string]>([
  ["en", ["Hello, welcome", "Thank you. Safe travels"]],
  ["es", ["¡Hola! Le damos la bienvenida", "¡Gracias y buen viaje!"]],
  ["ne", ["नमस्ते 🙏 स्वागत छ", "धन्यवाद 🙏 शुभ यात्रा"]],
  ["hi", ["नमस्ते 🙏 आपका स्वागत है", "धन्यवाद 🙏 आपकी यात्रा शुभ हो"]],
  ["ja", ["ようこそ", "ありがとうございました。お気をつけて"]],
  ["fr", ["Bonjour et bienvenue", "Merci et bon voyage"]],
  ["de", ["Herzlich willkommen", "Vielen Dank und gute Reise"]],
  ["it", ["Benvenuti", "Grazie e buon viaggio"]],
  ["pt", ["Boas-vindas", "Obrigado e boa viagem"]],
  ["ko", ["환영합니다", "감사합니다. 안녕히 가세요"]],
  ["zh", ["欢迎光临", "感谢您的光临，祝您一路平安"]],
  ["zh-Hant", ["歡迎光臨", "感謝您的光臨，祝您一路平安"]],
  ["ar", ["أهلاً وسهلاً", "شكراً لزيارتكم، نتمنى لكم رحلة سعيدة"]],
  ["id", ["Selamat datang", "Terima kasih, selamat jalan"]],
  ["th", ["ยินดีต้อนรับ", "ขอบคุณ ขอให้เดินทางโดยสวัสดิภาพ"]],
  ["vi", ["Xin chào và chào mừng quý khách", "Cảm ơn và hẹn gặp lại"]],
  ["nl", ["Van harte welkom", "Bedankt en goede reis"]],
  ["tr", ["Hoş geldiniz", "Teşekkürler, iyi yolculuklar"]],
]);

// Optional property policy for an explicit booking market. No geo lookup or likely-subtag guessing.
const markets = new Map(Object.entries({
  ES:"es", MX:"es", AR:"es", CL:"es", JP:"ja", NP:"ne", FR:"fr", DE:"de",
  IT:"it", PT:"pt", BR:"pt", KR:"ko", GB:"en", AU:"en", NZ:"en", NL:"nl", TH:"th", TR:"tr",
}));

export function greetingFor(tag: string | null, useMarket: boolean) {
  if (!tag) return;
  try {
    const locale = new Intl.Locale(tag.trim().replaceAll("_", "-"));
    const language = locale.language;
    if (!language || language === "und") return useMarket ? greetings.get(markets.get(locale.region ?? "") ?? "") : undefined;
    if (language === "zh" && (locale.script === "Hant" ||
        (!locale.script && ["TW","HK","MO"].includes(locale.region ?? "")))) return greetings.get("zh-Hant");
    return greetings.get(language) ?? greetings.get(languageOf(tag) ?? "");
  } catch { return undefined; }
}
