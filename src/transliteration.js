const LETTERS = {
  'ء': "'", 'ا': 'a', 'ب': 'b', 'ت': 't', 'ث': 'th', 'ج': 'j', 'ح': 'ḥ', 'خ': 'kh',
  'د': 'd', 'ذ': 'dh', 'ر': 'r', 'ز': 'z', 'س': 's', 'ش': 'sh', 'ص': 'ṣ', 'ض': 'ḍ',
  'ط': 'ṭ', 'ظ': 'ẓ', 'ع': 'ʿ', 'غ': 'gh', 'ف': 'f', 'ق': 'q', 'ك': 'k', 'ل': 'l',
  'م': 'm', 'ن': 'n', 'ه': 'h', 'و': 'w', 'ي': 'y', 'ى': 'ā', 'ة': 'a',
  'أ': 'a', 'إ': 'i', 'آ': 'ā', 'ؤ': "'", 'ئ': "'"
};
const VOWELS = { 'َ': 'a', 'ِ': 'i', 'ُ': 'u', 'ً': 'an', 'ٍ': 'in', 'ٌ': 'un', 'ٰ': 'ā' };
const SUN_LETTERS = /\bal([tdrzsṣḍṭẓn])\1/gi;
const IGNORED_MARKS = /[\u0652-\u065f\u0640]/;

// Arabic without short-vowel marks does not contain enough information to infer pronunciation.
export function transliterateArabic(text = '') {
  const normalized = String(text).normalize('NFKC');
  const arabicLetters = (normalized.match(/[\u0621-\u064A\u0671-\u06D3]/g) || []).length;
  const vowelMarks = (normalized.match(/[\u064B-\u0650\u0670]/g) || []).length;
  if (arabicLetters && vowelMarks < Math.ceil(arabicLetters * 0.6)) return '';
  const parts = [];
  let lastLetter = -1;
  for (const ch of normalized) {
    if (VOWELS[ch]) {
      if (ch === 'ٰ' && parts.at(-1) === 'a') parts[parts.length - 1] = 'ā';
      else parts.push(VOWELS[ch]);
    } else if (ch === 'ّ') {
      if (lastLetter >= 0 && parts[lastLetter - 1] !== parts[lastLetter]) {
        parts.splice(lastLetter + 1, 0, parts[lastLetter]);
        lastLetter++;
      }
    } else if (IGNORED_MARKS.test(ch)) continue;
    else if (ch === 'ي' && parts.at(-1) === 'i') parts[parts.length - 1] = 'ī';
    else if (ch === 'و' && parts.at(-1) === 'u') parts[parts.length - 1] = 'ū';
    else if (ch === 'ا' && parts.at(-1) === 'a') parts[parts.length - 1] = 'ā';
    else {
      const letter = LETTERS[ch];
      parts.push(letter ?? ch);
      if (letter) lastLetter = parts.length - 1;
    }
  }
  return parts.join('').replace(/aa/g, 'ā').replace(/ii/g, 'ī').replace(/uu/g, 'ū').replace(SUN_LETTERS, (_, letter) => `a${letter}-${letter}`).replace(/\s+/g, ' ').trim();
}

export function transliterationFor(text, saved = '') {
  return String(saved || '').trim() || transliterateArabic(text);
}
