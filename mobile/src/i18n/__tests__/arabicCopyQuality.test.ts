import { describe, expect, it } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import * as ts from 'typescript';
import ar from '../locales/ar.json';
import en from '../locales/en.json';
import he from '../locales/he.json';

const ARABIC_LETTER = /[ء-غف-ي]/;
const ARABIC_INDIC_DIGIT = /[٠-٩۰-۹]/;

type Lang = 'ar' | 'en' | 'he';

/** A line that promises something for a later build, or speaks internal jargon. */
function promisesLater(lang: Lang, text: string): boolean {
  switch (lang) {
    case 'ar':
      // «قريبًا/قريباً/قريبا» as a word (never «تقريباً»), «عن قريب», «بالقريب».
      return /(^|[^\u0600-\u06FF])قريب(ًا|اً|ا)(?![\u0600-\u06FF])|عن قريب|بالقريب|نافذة حداثة/.test(text);
    case 'en':
      // "soon" as a promise; not "starts soon", "again soon", "too soon", "as soon".
      return /(?<!\b(?:starts|start|again|too|as)\s)\bsoon\b|\bin a (future|later) (version|update)\b|freshness window/i.test(text);
    case 'he':
      // «בקרוב» as a promise; not «מתחיל/מתחילה בקרוב», «שוב בקרוב».
      return /(?<!(?:מתחיל|מתחילה|שוב)\s)בקרוב|חלון טריות/.test(text);
  }
}

describe('production Arabic copy', () => {
  it('does not ship internal roadmap copy', () => {
    for (const bundle of [ar, en, he] as Record<string, unknown>[]) {
      expect(bundle).not.toHaveProperty('settingsNote');
    }
    expect(Object.values(ar).join('\n')).not.toMatch(/الجولة القادمة|تُصمَّم|roadmap/i);
  });

  // POLISH-MOBILE sweep, widened by its review (m5): no promise of a later
  // build in any language, and no planner jargon. A time that is simply close
  // («بيبلش قريب», "starts soon", "try again soon") is not a promise.
  it('promises nothing for later and speaks no internal jargon', () => {
    for (const [lang, bundle] of [['ar', ar], ['en', en], ['he', he]] as const) {
      const found = Object.entries(bundle as Record<string, unknown>)
        .filter(([, value]) => typeof value === 'string' && promisesLater(lang, value))
        .map(([key]) => `${lang}.${key}`);
      expect(found).toEqual([]);
    }
  });

  it('knows a promise from a time that is close', () => {
    const promises: [Lang, string][] = [
      ['ar', 'سنضيفها قريبًا.'], ['ar', 'سنضيفها قريباً.'], ['ar', 'سنضيفها قريبا.'], ['ar', 'قريبا'],
      ['ar', 'ستكون متاحة عن قريب.'], ['ar', 'بالقريب العاجل.'], ['ar', 'لا توجد نافذة حداثة بعد.'],
      ['en', 'Coming soon'], ['en', 'Available soon.'], ['en', 'Soon.'], ['en', 'Arriving in a future version.'],
      ['en', 'No freshness window yet.'],
      ['he', 'יגיע בקרוב.'], ['he', 'בקרוב'], ['he', 'אין עדיין חלון טריות.'],
    ];
    const close: [Lang, string][] = [
      ['ar', 'التزام ضروري يبدأ بعد قليل'], ['ar', 'الوقت قريب جدًا للتذكير، ابدأ الآن.'], ['ar', 'للمدة نفسها تقريبًا: 3.'],
      ['en', 'A Must item starts soon'], ['en', "Google didn't answer. Try again soon."], ['en', 'This meeting starts too soon to prepare for.'],
      ['he', 'משהו חובה מתחיל בקרוב'], ['he', 'נסו שוב בקרוב.'], ['he', 'הפגישה מתחילה בקרוב מדי להכנה.'],
    ];
    for (const [lang, text] of promises) expect([lang, text, promisesLater(lang, text)]).toEqual([lang, text, true]);
    for (const [lang, text] of close) expect([lang, text, promisesLater(lang, text)]).toEqual([lang, text, false]);
  });

  it('pins the audited critical repairs', () => {
    // Parcels (and flights) are not offered anywhere until a provider is
    // approved (closure CL7, council ruling): the key is gone, not renamed.
    // #687 had corrected «طرد» to «شحنة» here; CL7 removed the row itself.
    expect(ar).not.toHaveProperty('xPackage');
    // The clipboard body names the button that sends the text, by its label.
    expect(ar.captureClipboardBody).toContain(`قبل أن تختار «${ar.captureClipboardUse}»`);
    expect(ar.memoryDeleteAllAlso).toContain('ما تعلّمناه');
    expect(ar.memoryWhyNoObservations).toBe('لم نستنتج هذا من مراقبة أي شيء.');
    expect(ar.notifGentleBody).toContain('حدّدت له وقتًا');
    expect(ar.undonePartialTitle).toBe('تم التراجع جزئيًا');
    expect(ar.widgetSaveFailed).toContain('على هذا الهاتف');
    expect(ar.obConsentSaving).toBe('جارٍ الحفظ…');
    expect(ar.shareAnalyzing).toBe('جارٍ قراءة ما شاركته…');
    expect(ar.financialAddBillTitle).toBe('إضافة فاتورة لا تظهر في مصدرك');
    expect(ar.icsFeedsApplyMove).toBe('نقل التزامي إلى الوقت نفسه');
    expect(ar.feedbackHistoryTitle).toBe('ما تعلّمه منك');
    expect(ar.sourcesBody).toBe('مصادر تضيف التزامات إلى أيامك تلقائيًا.');
    expect(ar.widgetShowTitlesBody).not.toMatch(/آيفون|iPhone|iOS/);
  });

  // ARABIC_STYLE_GUIDE.md: a button is a verbal noun («حفظ», not «احفظ»).
  it('uses the canonical labels for core actions', () => {
    expect(ar.editItemSave).toBe('حفظ');
    expect(ar.nextStepEditSave).toBe('حفظ');
    expect(ar.accept).toBe('قبول');
    expect(ar.planAccept).toBe('قبول الخطة');
    expect(ar.editClose).toBe('إغلاق');
    expect(ar.detailsEdit).toBe('تعديل');
    expect(ar.notNow).toBe('ليس الآن');
    expect(ar.rowPostpone).toBe('ليس الآن');
    expect(ar.notYet).toBe('ليس بعد');
    expect(ar.dropIt).toBe('إلغاء عن قصد');
    expect(ar.done).toBe('تمّت');
  });

  it('uses the agreed vocabulary and Latin digits', () => {
    const copy = Object.entries(ar)
      .filter(([key, value]) => typeof value === 'string' && key !== 'suggestionNote' && key !== 'authTitle')
      .map(([, value]) => value)
      .join('\n');

    expect(copy).not.toMatch(ARABIC_INDIC_DIGIT);
    expect(copy).not.toMatch(/مايبي سيتر|هلأ|(?<!هلّ)هلق|أيمتى|إيمتى|(^|\s)لسا(?=\s|[.،؟!])/m);
    expect(copy).not.toMatch(/(^|\s)يلي(?=\s|[.،؟!])|الإشيا|الزق|دوس|طُلّ/);
    expect(copy).not.toMatch(/كمان مرة|مرة تانية|حوالين|(^|\s)متل(?=\s|[.،؟!])|لأنو/);
    expect(copy).not.toMatch(/(^|\s)(?:ما فينا|فينا|فيك)(?=\s|[.،؟!])|(^|\s)النت(?=\s|[.،؟!])/m);
    expect(copy).not.toMatch(/خطّة|(?<![؀-ۿ])هذي(?![؀-ۿ])|موديل/);
    expect(ar.icsFeedsHelp).toContain('Moodle (مودل)');
    expect(`${ar.obRecBody}\n${ar.financialPrivacyNote}`).toMatch(/نموذج ذكاء اصطناعي/);
    expect(ar.suggestionNote).toBe('هذا اقتراح. لم يتغيّر أي شيء بعد.');
  });
});

function tsxFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '__tests__' ? [] : tsxFiles(full);
    }
    return entry.isFile() && entry.name.endsWith('.tsx') ? [full] : [];
  });
}

describe('Arabic UI copy ownership', () => {
  it('keeps Arabic user-facing strings in locale files', () => {
    const sourceRoot = path.resolve(__dirname, '../..');
    const violations: string[] = [];

    for (const file of tsxFiles(sourceRoot)) {
      const source = fs.readFileSync(file, 'utf8');
      const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const relative = path.relative(sourceRoot, file);

      const visit = (node: ts.Node) => {
        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isJsxText(node)) {
          const value = node.getText(ast).replace(/^['"`]|['"`]$/g, '').trim();
          const allowedLanguageEndonym = relative === 'features/capture/voice/VoiceLanguageChip.tsx'
            && value === 'عربي';
          if (ARABIC_LETTER.test(value) && !allowedLanguageEndonym) {
            const line = ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1;
            violations.push(`${relative}:${line}: ${value}`);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(ast);
    }

    expect(violations).toEqual([]);
  });
});
