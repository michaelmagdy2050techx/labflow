/**
 * UI PREVIEW FIXTURES — design review only.
 * Every value here is fictional and exists to show layouts before the API is built.
 * These screens will be wired to the real API in phase 2/3; this file is then deleted.
 * Money is kept as strings (as the API returns it) — never floats.
 */

export type Cap = "lavender" | "red" | "gold" | "sky" | "grey" | "green";

export const capLabel: Record<Cap, string> = {
  lavender: "EDTA",
  red: "بدون مانع تجلط",
  gold: "SST جل",
  sky: "سيترات",
  grey: "فلورايد",
  green: "هيبارين",
};

export const previewTenant = {
  name: "معمل تجريبي",
  slug: "demo",
  brandColor: "#0f766e",
  branches: ["الفرع الرئيسي", "فرع المعادي"],
};

export const kpis = [
  { label: "طلبات النهارده", value: "148", hint: "+12 عن امبارح" },
  { label: "عينات مستنية الاستلام", value: "23", hint: "4 منهم زيارات منزلية" },
  { label: "نتايج مستنية الاعتماد", value: "31", hint: "أقدمها من ساعتين و10 دقايق" },
  { label: "متوسط وقت التسليم", value: "5:40", hint: "ساعة، والهدف 6 ساعات" },
];

export type Stage = "ordered" | "collected" | "received" | "processing" | "review" | "released";

export const stageLabel: Record<Stage, string> = {
  ordered: "اتطلب",
  collected: "اتسحب",
  received: "اتستلم في المعمل",
  processing: "تحت التشغيل",
  review: "مستني المراجعة",
  released: "اتسلّم",
};

export const pipeline: Record<Stage, Cap[]> = {
  ordered: ["lavender", "gold", "gold", "grey", "sky", "lavender", "gold"],
  collected: ["gold", "lavender", "lavender", "red", "gold"],
  received: ["gold", "gold", "lavender", "sky", "green", "gold", "lavender", "grey", "gold"],
  processing: ["lavender", "gold", "gold", "gold", "red", "lavender", "gold", "sky", "gold", "lavender", "gold"],
  review: ["gold", "lavender", "gold", "gold", "grey", "gold"],
  released: ["gold", "lavender", "gold", "red", "gold", "sky", "lavender", "gold", "gold", "grey", "gold", "lavender"],
};

export const criticalAlerts = [
  { id: "SP-260412-0087", cap: "gold" as Cap, patient: "مريض تجريبي ٣", test: "بوتاسيوم", value: "6.9", unit: "mmol/L", since: "منذ 6 دقايق" },
  { id: "SP-260412-0102", cap: "lavender" as Cap, patient: "مريض تجريبي ٧", test: "هيموجلوبين", value: "5.8", unit: "g/dL", since: "منذ 18 دقيقة" },
];

export const homeVisits = [
  { time: "09:00", area: "مدينة نصر", collector: "مندوب ١", status: "وصل" },
  { time: "09:30", area: "مصر الجديدة", collector: "مندوب ٢", status: "في الطريق" },
  { time: "10:00", area: "المعادي", collector: "مندوب ١", status: "متأخر 15 دقيقة" },
  { time: "10:30", area: "التجمع الخامس", collector: "—", status: "محتاج تعيين" },
];

export type Flag = "N" | "H" | "L" | "HH" | "LL";

export const worklist = {
  specimen: { id: "SP-260412-0087", cap: "gold" as Cap, patient: "مريض تجريبي ٣", age: "54 سنة", sex: "ذكر", fasting: "صايم 10 ساعات", branch: "الفرع الرئيسي", received: "08:42" },
  rows: [
    { code: "GLU", name: "جلوكوز صايم", value: "112", unit: "mg/dL", range: "70 – 99", flag: "H" as Flag, previous: "104" },
    { code: "CREA", name: "كرياتينين", value: "1.1", unit: "mg/dL", range: "0.7 – 1.3", flag: "N" as Flag, previous: "1.0" },
    { code: "UREA", name: "يوريا", value: "38", unit: "mg/dL", range: "15 – 45", flag: "N" as Flag, previous: "35" },
    { code: "K", name: "بوتاسيوم", value: "6.9", unit: "mmol/L", range: "3.5 – 5.1", flag: "HH" as Flag, previous: "4.6" },
    { code: "NA", name: "صوديوم", value: "139", unit: "mmol/L", range: "136 – 145", flag: "N" as Flag, previous: "140" },
    { code: "ALT", name: "ALT", value: "", unit: "U/L", range: "≤ 41", flag: "N" as Flag, previous: "29" },
  ],
  rangeNote: "المعدلات مأخوذة من إعدادات المعمل (ذكر، 18–65 سنة، جهاز Chem-A). مفيش معدلات ثابتة في الكود.",
};

export const bookableTests = [
  { name: "صورة دم كاملة", prep: "مش محتاج صيام", price: "180.00", tat: "نفس اليوم" },
  { name: "سكر صايم", prep: "صيام 8–12 ساعة", price: "60.00", tat: "نفس اليوم" },
  { name: "وظائف كبد", prep: "مش محتاج صيام", price: "320.00", tat: "نفس اليوم" },
  { name: "هرمون الغدة الدرقية TSH", prep: "مش محتاج صيام", price: "250.00", tat: "24 ساعة" },
  { name: "فيتامين د", prep: "مش محتاج صيام", price: "550.00", tat: "48 ساعة" },
];

export const slots = ["08:00", "08:30", "09:00", "09:30", "10:00", "10:30", "11:00", "11:30"];
export const fullSlots = new Set(["09:00", "10:30"]);

export const plans = [
  { name: "Starter", price: "1,500", period: "شهرياً", for: "معمل بفرع واحد", items: ["فرع واحد و5 مستخدمين", "حجز أونلاين وبوابة مريض", "تقارير PDF بكود تحقق", "1,500 طلب في الشهر"] },
  { name: "Professional", price: "3,900", period: "شهرياً", for: "معمل بيكبر وعنده زيارات منزلية", items: ["3 فروع و20 مستخدم", "زيارات منزلية وتطبيق المندوب", "مخزون ومشتريات", "دومين خاص بالمعمل"], featured: true },
  { name: "Business", price: "8,500", period: "شهرياً", for: "سلسلة معامل", items: ["10 فروع ومستخدمين بلا حد", "ربط الأجهزة (ASTM / HL7)", "تقارير مالية وتحليلات متقدمة", "تطبيق مريض بهوية المعمل"] },
];

export const tenants = [
  { name: "معمل تجريبي", host: "demo.labflow.app", plan: "Professional", status: "ACTIVE", branches: 2, orders: "4,210", renews: "2027-01-04" },
  { name: "معمل نموذج ٢", host: "lab2.labflow.app", plan: "Starter", status: "TRIALING", branches: 1, orders: "312", renews: "2026-12-21" },
  { name: "معمل نموذج ٣", host: "results.example.com", plan: "Business", status: "ACTIVE", branches: 7, orders: "28,940", renews: "2027-03-15" },
  { name: "معمل نموذج ٤", host: "lab4.labflow.app", plan: "Starter", status: "PAST_DUE", branches: 1, orders: "1,108", renews: "2026-12-02" },
  { name: "معمل نموذج ٥", host: "lab5.labflow.app", plan: "Professional", status: "SUSPENDED", branches: 3, orders: "0", renews: "—" },
];

export const pendingRegistrations = [
  { lab: "معمل طلب جديد ١", city: "الإسكندرية", plan: "Starter", submitted: "منذ ساعتين" },
  { lab: "معمل طلب جديد ٢", city: "طنطا", plan: "Professional", submitted: "امبارح" },
];
