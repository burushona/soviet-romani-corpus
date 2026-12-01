"""
Build the static search index for the Soviet Romani corpus.

Usage (from this folder):
    python build_corpus.py --texts PATH_TO_TXT_FOLDER --meta PATH_TO_meta.xlsx
                           --parser PATH_TO_uniparser-soviet-romani

The texts stay on your computer. Only the folder docs/data/ is written,
and that (together with docs/index.html, app.js, style.css) is what goes
on GitHub Pages.
"""
import argparse
import csv
import json
import os
import random
import re
import sys
import time
from collections import Counter, defaultdict

# ---------------------------------------------------------------------------
# Settings you may want to edit
# ---------------------------------------------------------------------------

# Metadata columns: header in the file -> how the site uses it.
#   'filter_multi' : list of checkboxes; values split at '/'
#   'filter_range' : from-to (numbers)
#   'filter_text'  : free-text box ("contains")
#   'show'         : shown with each hit, not a filter
#   'cite'         : full bibliographic reference, shown on hover
# Columns not listed here are not published.
FIELDS = {
    'автор': 'filter_text',
    'название': 'show',
    'год': 'filter_range',
    'вид': 'filter_multi',
    'перевод': 'filter_multi',
    'переводчик': 'filter_text',
    'выходные данные': 'cite',
}
FILE_COLUMN = 'название файла'

# Normalisation of metadata values (applied after splitting at '/').
NORMALISE = {
    'вид': {
        'худ': 'художественная литература',
        'публ': 'публицистика',
        'публ.': 'публицистика',
        'стих': 'стихи',
        'учебная литература': 'учебная литература',
        'пьеса': 'пьеса',
    },
    'перевод': {'да?': 'да (?)', '?': 'неизвестно'},
}

SENTENCES_PER_SHARD = 400
POSTINGS_SHARD_BYTES = 150_000
RANDOM_SEED = 20261124

# Latin letters that look like Cyrillic ones (OCR / typing mix-ups)
LAT2CYR = str.maketrans({'a': 'а', 'c': 'с', 'e': 'е', 'o': 'о', 'p': 'р', 'x': 'х', 'y': 'у',
                         'A': 'А', 'B': 'В', 'C': 'С', 'E': 'Е', 'H': 'Н', 'K': 'К', 'M': 'М',
                         'O': 'О', 'P': 'Р', 'T': 'Т', 'X': 'Х'})
HOMOGLYPHS = set('aceopxyABCEHKMOPTX')

# ---------------------------------------------------------------------------

rxWord = re.compile(r"[^\W\d_]+(?:[-'’][^\W\d_]+)*|\d+(?:[.,]\d+)*", re.UNICODE)
rxCyr = re.compile('[а-яёґА-ЯЁҐ]')
rxLat = re.compile('[a-zA-Z]')
# sentence end: . ! ? … (possibly repeated, possibly followed by a closing quote/bracket)
rxSentEnd = re.compile(r'([.!?…]+[»"”)]*)(\s+)(?=[«"„(\-—–A-ZА-ЯЁҐ0-9])')
# speaker label at the start of a line in plays: "Рябой:", "Лавр. лист:", "Все:"
rxSpeaker = re.compile(r'^\s*(?:\d+\)\s*)?[А-ЯЁҐ][\w\-]*\.?(?:\s+[\w\-]+\.?){0,2}\s*:')
rxParen = re.compile(r'\([^()]*\)')


def fix_homoglyphs(word, stats):
    """Turn Latin look-alike letters into Cyrillic in words that are
    otherwise Cyrillic, or that consist only of look-alikes."""
    if not rxLat.search(word):
        return word
    if rxCyr.search(word) or all(c in HOMOGLYPHS for c in word if c.isalpha()):
        stats['homoglyph_words'] += 1
        return word.translate(LAT2CYR)
    return word


def read_metadata(path):
    if path.lower().endswith('.xlsx'):
        import openpyxl
        ws = openpyxl.load_workbook(path, read_only=True, data_only=True).worksheets[0]
        rows = [[('' if c is None else str(c).strip()) for c in r] for r in ws.iter_rows(values_only=True)]
    else:
        with open(path, encoding='utf-8-sig', newline='') as f:
            sample = f.read(4096)
            f.seek(0)
            dialect = csv.Sniffer().sniff(sample, delimiters=',;\t')
            rows = [[c.strip() for c in r] for r in csv.reader(f, dialect)]
    header = [h.strip() for h in rows[0]]
    out = []
    for r in rows[1:]:
        if not any(r):
            continue
        r = r + [''] * (len(header) - len(r))
        out.append(dict(zip(header, r)))
    return header, out


def normalise_value(field, value):
    if value == '':
        return []
    if value.endswith('.0') and value[:-2].isdigit():
        value = value[:-2]
    parts = [value]
    if FIELDS.get(field) == 'filter_multi':
        parts = [p.strip() for p in value.split('/') if p.strip()]
    if FIELDS.get(field) == 'filter_text':
        # "А. Светлово" and "А.Светлово" -> same spelling
        parts = [re.sub(r'\.\s*', '. ', p).strip() for p in parts]
    norm = NORMALISE.get(field, {})
    return [norm.get(p, p) for p in parts]


def split_sentences(line):
    pieces, start = [], 0
    for m in rxSentEnd.finditer(line):
        pieces.append(line[start:m.end(1)])
        start = m.end(2)
    pieces.append(line[start:])
    return [p for p in pieces if p.strip()]


def tokenise(text, stats):
    """Return (words, glue): glue[i] is the text before words[i],
    glue[-1] the text after the last word."""
    words, glue, pos = [], [], 0
    for m in rxWord.finditer(text):
        glue.append(text[pos:m.start()])
        words.append(fix_homoglyphs(m.group(0), stats))
        pos = m.end()
    glue.append(text[pos:])
    return words, glue


def mark_asides(line, words, glue):
    """Return (label, paren): indices of words in a speaker label at the
    start of the line, and of words inside parentheses."""
    offs, pos = [], 0
    for g, w in zip(glue, words):
        pos += len(g)
        offs.append(pos)
        pos += len(w)
    label, paren = set(), set()
    m = rxSpeaker.match(line)
    if m:
        label = {i for i, o in enumerate(offs) if o < m.end()}
    for m in rxParen.finditer(line):
        paren |= {i for i, o in enumerate(offs) if m.start() <= o < m.end()}
    return label, paren - label


def runs(idx):
    """[1,2,3,7,8] -> [[1,2,3],[7,8]]"""
    out = []
    for i in sorted(idx):
        if out and i == out[-1][-1] + 1:
            out[-1].append(i)
        else:
            out.append([i])
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--texts', required=True, help='folder with the .txt files, or a .zip archive of them')
    ap.add_argument('--meta', required=True)
    ap.add_argument('--parser', required=True, help='folder of uniparser-soviet-romani')
    ap.add_argument('--out', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), 'docs', 'data'))
    ap.add_argument('--russian-threshold', type=float, default=0.5,
                    help='a sentence counts as Russian if fewer than this share '
                         'of its words have a Romani analysis')
    ap.add_argument('--paren-threshold', type=float, default=0.7,
                    help='the same for text in parentheses (stage directions in plays)')
    ap.add_argument('--shuffle', action='store_true',
                    help='store sentences in random order and switch off reading whole texts')
    args = ap.parse_args()

    sys.path.insert(0, os.path.abspath(args.parser))
    from uniparser_soviet_romani import SovietRomaniAnalyzer

    t0 = time.time()
    stats = Counter()
    header, meta_rows = read_metadata(args.meta)
    missing = [f for f in list(FIELDS) + [FILE_COLUMN] if f not in header]
    if missing:
        sys.exit('These columns are not in the metadata file: ' + ', '.join(missing))

    # --- find the files (a folder, or a .zip archive) ---------------------------
    files = {}
    zf = None
    if args.texts.lower().endswith('.zip'):
        import zipfile
        zf = zipfile.ZipFile(args.texts)
        for info in zf.infolist():
            name = info.filename
            if not info.flag_bits & 0x800:
                # names in archives made by Windows "Send to > Compressed folder"
                # are often in the DOS Cyrillic code page
                try:
                    name = name.encode('cp437').decode('cp866')
                except (UnicodeEncodeError, UnicodeDecodeError):
                    pass
            if name.lower().endswith('.txt') and not name.startswith('__MACOSX'):
                files[name.lower()] = info.filename
                files.setdefault(name.rsplit('/', 1)[-1].lower(), info.filename)
    else:
        for root, _, names in os.walk(args.texts):
            for n in names:
                if n.lower().endswith('.txt'):
                    full = os.path.join(root, n)
                    rel = os.path.relpath(full, args.texts).replace('\\', '/')
                    files[rel.lower()] = full
                    files.setdefault(n.lower(), full)
    docs, doc_files = [], []
    for row in meta_rows:
        fn = row[FILE_COLUMN].strip()
        key = fn.lower() if fn.lower().endswith('.txt') else fn.lower() + '.txt'
        if key not in files:
            print('  metadata row without a text file:', fn)
            stats['meta_without_file'] += 1
            continue
        d = {}
        for f, how in FIELDS.items():
            vals = normalise_value(f, row.get(f, ''))
            if how == 'filter_range':
                try:
                    d[f] = int(float(vals[0])) if vals else None
                except ValueError:
                    d[f] = None
            elif how == 'filter_multi':
                d[f] = vals
            else:
                d[f] = ' / '.join(vals) if how == 'filter_text' else (vals[0] if vals else '')
        docs.append(d)
        doc_files.append(files[key])
    used = set(doc_files)
    for full in set(files.values()):
        if full not in used:
            print('  text file without metadata (left out):', full.replace('\\', '/').rsplit('/', 1)[-1])
            stats['file_without_meta'] += 1

    # --- read, split, tokenise ------------------------------------------------
    sentences = []   # [doc, words, glue, label_idx, paren_idx]
    for di, path in enumerate(doc_files):
        if zf:
            text = zf.read(path).decode('utf-8-sig', errors='replace')
        else:
            with open(path, encoding='utf-8-sig', errors='replace') as f:
                text = f.read()
        text = text.replace('\r\n', '\n').replace('\r', '\n')
        for line in text.split('\n'):
            line = re.sub(r'[ \t ]+', ' ', line).strip()
            if not line:
                continue
            # asides are found on the whole line, then mapped to sentences
            lw, lg = tokenise(line, stats)
            label, paren = mark_asides(line, lw, lg)
            wi = 0
            first = True
            for s in split_sentences(line):
                w, g = tokenise(s, Counter())
                idx = range(wi, wi + len(w))
                sentences.append([di, w, g,
                                  [i - wi for i in idx if i in label],
                                  [i - wi for i in idx if i in paren],
                                  1 if first else 0])
                first = False
                wi += len(w)
                stats['tokens'] += len(w)
    print(f'{len(docs)} texts, {len(sentences)} sentences, {stats["tokens"]} tokens '
          f'({time.time() - t0:.0f} s)')

    # --- analyse ------------------------------------------------------------------
    forms = Counter(w.lower() for s in sentences for w in s[1])
    form_list = sorted(forms)
    print(f'Analysing {len(form_list)} different word forms (this takes a few minutes)...')
    a = SovietRomaniAnalyzer(mode='strict')
    analyses = a.analyze_words(form_list, format='json')
    lemmas, gramms, trans = {}, {}, {}

    def intern(d, s):
        if s not in d:
            d[s] = len(d)
        return d[s]

    ana_index, anas, form_anas = {}, [], []
    for wf, al in zip(form_list, analyses):
        ids = []
        for an in al:
            if not an.get('lemma'):
                continue
            g = an.get('gramm', [])
            g = ','.join(g) if isinstance(g, list) else g
            key = (an['lemma'], g, an.get('gloss', ''), an.get('wfGlossed', ''),
                   an.get('trans_ru', ''), an.get('trans_en', ''))
            if key not in ana_index:
                ana_index[key] = len(anas)
                anas.append([intern(lemmas, key[0]), intern(gramms, key[1]), key[2], key[3],
                             intern(trans, key[4]), intern(trans, key[5])])
            ids.append(ana_index[key])
        form_anas.append(sorted(set(ids)))
    analysed = {wf for wf, ids in zip(form_list, form_anas) if ids}

    # --- Russian passages ----------------------------------------------------
    # Speaker labels always count as asides. A passage in parentheses, or a
    # whole sentence of at least 3 words, counts as Russian if most of its
    # words have no Romani analysis.
    def mostly_unanalysed(ws, threshold):
        ws = [w.lower() for w in ws if not w.isdigit()]
        return sum(w in analysed for w in ws) / max(1, len(ws)) < threshold

    for s in sentences:
        keep = []
        for g in runs(s[4]):
            if mostly_unanalysed([s[1][i] for i in g], args.paren_threshold):
                keep += g
        rest = [i for i in range(len(s[1])) if i not in set(s[3]) and i not in set(keep)]
        if len(rest) >= 3 and mostly_unanalysed([s[1][i] for i in rest], args.russian_threshold):
            keep += rest
        s[4] = sorted(keep)
    stats['aside_tokens'] = sum(len(s[3]) + len(s[4]) for s in sentences)

    # --- optionally shuffle sentences, so that texts cannot be read in order ----
    if args.shuffle:
        random.seed(RANDOM_SEED)
        random.shuffle(sentences)
    else:
        for si, s in enumerate(sentences):
            d = docs[s[0]]
            d.setdefault('s0', si)
            d['s1'] = si

    # --- postings -------------------------------------------------------------------
    form_id = {wf: i for i, wf in enumerate(form_list)}
    postings = defaultdict(list)
    freq = Counter()
    for si, s in enumerate(sentences):
        aside = set(s[3]) | set(s[4])
        for p, w in enumerate(s[1]):
            fi = form_id[w.lower()]
            postings[fi] += [si, -p - 1 if p in aside else p]
            if p not in aside:
                freq[fi] += 1

    os.makedirs(os.path.join(args.out, 'p'), exist_ok=True)
    os.makedirs(os.path.join(args.out, 's'), exist_ok=True)
    for d in ('p', 's'):
        for f in os.listdir(os.path.join(args.out, d)):
            os.remove(os.path.join(args.out, d, f))

    shard_of_form, shard, size, sh = [], {}, 0, 0
    for fi in range(len(form_list)):
        if size > POSTINGS_SHARD_BYTES:
            dump(shard, os.path.join(args.out, 'p', f'{sh}.json'))
            shard, size, sh = {}, 0, sh + 1
        shard[fi] = postings[fi]
        size += 6 * len(postings[fi]) + 8
        shard_of_form.append(sh)
    dump(shard, os.path.join(args.out, 'p', f'{sh}.json'))

    for k in range(0, len(sentences), SENTENCES_PER_SHARD):
        chunk = [[s[0], s[1], s[2], s[3], s[4], s[5]] for s in sentences[k:k + SENTENCES_PER_SHARD]]
        dump(chunk, os.path.join(args.out, 's', f'{k // SENTENCES_PER_SHARD}.json'))

    dump({'lemmas': list(lemmas), 'gramms': list(gramms), 'trans': list(trans), 'anas': anas,
          'forms': form_list, 'formAnas': form_anas,
          'freq': [freq[i] for i in range(len(form_list))], 'shard': shard_of_form},
         os.path.join(args.out, 'vocab.json'))
    dump([s[0] for s in sentences], os.path.join(args.out, 'sentdoc.json'))

    fields = []
    for f, how in FIELDS.items():
        e = {'name': f, 'type': how}
        if how == 'filter_multi':
            c = Counter(v for d in docs for v in d[f])
            e['values'] = [v for v, _ in c.most_common()]
        if how == 'filter_range':
            ys = [d[f] for d in docs if d[f] is not None]
            e['min'], e['max'] = (min(ys), max(ys)) if ys else (None, None)
        fields.append(e)
    tok_romani = stats['tokens'] - stats['aside_tokens']
    ana_tok = sum(freq[form_id[w]] for w in analysed)
    info = {'fields': fields, 'docs': docs, 'sentencesPerShard': SENTENCES_PER_SHARD,
            'readable': not args.shuffle,
            'stats': {'texts': len(docs), 'sentences': len(sentences), 'tokens': stats['tokens'],
                      'romaniTokens': tok_romani, 'analysedShare': round(ana_tok / max(1, tok_romani), 4),
                      'built': time.strftime('%Y-%m-%d')}}
    dump(info, os.path.join(args.out, 'meta.json'))

    print(f'Done in {time.time() - t0:.0f} s.')
    print(f'  tokens: {stats["tokens"]}, of them in speaker labels / Russian passages: '
          f'{stats["aside_tokens"]}')
    print(f'  analysed: {100 * ana_tok / max(1, tok_romani):.1f}% of the Romani tokens')
    print(f'  words with Latin look-alike letters fixed: {stats["homoglyph_words"]}')
    if stats['meta_without_file'] or stats['file_without_meta']:
        print(f'  metadata rows without a file: {stats["meta_without_file"]}, '
              f'files without metadata: {stats["file_without_meta"]}')
    total = sum(os.path.getsize(os.path.join(r, f)) for r, _, fs in os.walk(args.out) for f in fs)
    print(f'  index size: {total / 1e6:.1f} MB in {args.out}')


def dump(obj, path):
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(obj, f, ensure_ascii=False, separators=(',', ':'))


if __name__ == '__main__':
    main()
