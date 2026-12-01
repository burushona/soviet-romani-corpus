'use strict';
// Cyrillic -> Latin transliteration of Soviet Romani.
// Edit the tables below to change the scheme; the site uses only this file.

const TR_LETTERS = {
  'а': 'a', 'б': 'b', 'в': 'v', 'г': 'g', 'ґ': 'h', 'д': 'd', 'ж': 'ž', 'з': 'z',
  'и': 'i', 'і': 'i', 'й': 'j', 'к': 'k', 'л': 'l', 'м': 'm', 'н': 'n', 'о': 'o',
  'п': 'p', 'р': 'r', 'с': 's', 'т': 't', 'у': 'u', 'ф': 'f', 'х': 'x', 'ц': 'c',
  'ч': 'č', 'ш': 'š', 'щ': 'šč', 'ъ': '', 'ы': 'y', 'э': 'e',
};
// я ё ю е: after a consonant they mark palatalisation (ʼ + vowel),
// otherwise (word-initially, after a vowel, after ь/ъ) they are j + vowel.
const TR_IOTATED = {'я': 'a', 'ё': 'o', 'ю': 'u', 'е': 'e'};
const TR_SOFT = 'ʼ';                       // U+02BC, also used for ь
const TR_NO_MARK = new Set('жшчщцй');      // no palatalisation mark after these
const TR_ASPIRATED = new Set('кптч');       // х after these is aspiration: кх kh, пх ph, тх th, чх čh
const TR_VOWELS = new Set('аеёиіоуыэюя');

function translit(word) {
  let out = '';
  const w = [...word];
  for (let i = 0; i < w.length; i++) {
    const ch = w[i], lo = ch.toLowerCase(), up = ch !== lo;
    const prev = i ? w[i - 1].toLowerCase() : '';
    let r;
    if (lo in TR_IOTATED) {
      const v = TR_IOTATED[lo];
      if (prev && !TR_VOWELS.has(prev) && prev !== 'ь' && prev !== 'ъ' && /[а-яёґі]/.test(prev)) {
        r = TR_NO_MARK.has(prev) ? v : TR_SOFT + v;
      } else r = 'j' + v;
    } else if (lo === 'х' && TR_ASPIRATED.has(prev)) {
      r = 'h';
    } else if (lo === 'ь') {
      r = TR_SOFT;
    } else if (lo in TR_LETTERS) {
      r = TR_LETTERS[lo];
    } else r = lo;
    if (up && r) {
      // capitalise: Ч -> Č, Я -> Ja; whole-word capitals stay capitals
      const allCaps = word.length > 1 && word === word.toUpperCase();
      r = allCaps ? r.toUpperCase() : r[0].toUpperCase() + r.slice(1);
    }
    out += r;
  }
  return out;
}

// for searching: Latin input is compared without the palatalisation mark
function looseLatin(s) { return s.toLowerCase().replace(/[ʼ'’]/g, ''); }
function hasLatin(s) { return /[a-zčšžʼ]/i.test(s); }
