#!/usr/bin/env python3
"""Build the compact offline academic dictionary used by Papereader.

Source: ECDICT (MIT) CSV. The full CSV is not committed.
Usage: python tools/build_ecdict.py <path-to-ecdict.csv>
"""
import csv
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
DEFAULT_CSV = pathlib.Path.home() / 'AppData/Local/Temp/ecdict.csv'
EC_PATH = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_CSV

free_path = ROOT / 'vendor/dict/freedict-eng-zho.json'
free = json.loads(free_path.read_text(encoding='utf-8'))
freekeys = {key.lower() for key in free}

seed_text = ' '.join([
    (ROOT / 'README.md').read_text(encoding='utf-8'),
    (ROOT / 'BUILD_PROCESS.md').read_text(encoding='utf-8'),
    (ROOT / 'PROJECT_INTRO.md').read_text(encoding='utf-8'),
])
seed = {word.lower() for word in re.findall(r"[A-Za-z][A-Za-z'’\-]{2,}", seed_text)}
seed |= {
    'abundance', 'adaptation', 'allele', 'alignment', 'amino', 'annotation', 'assembly', 'bayesian',
    'biodiversity', 'biogeography', 'calibration', 'clade', 'cladistics', 'coevolution', 'coleoptera',
    'congeneric', 'divergence', 'dispersal', 'endemic', 'endemism', 'genome', 'genomic', 'genotype',
    'genus', 'holotype', 'hypothesis', 'lineage', 'lucanidae', 'mitochondrial', 'mitogenome',
    'mitogenomic', 'morphology', 'morphometric', 'ontogeny', 'paratype', 'phylogeny', 'phylogenetic',
    'phylogenomics', 'population', 'protein', 'spidroin', 'specimen', 'taxonomy', 'taxon', 'topology',
    'trait', 'voucher', 'dorcus', 'serrognathus', 'kirchnerius', 'falcicornis', 'eurytrachellelus',
    'hemisodorcus', 'velutinodorcus', 'eurydorcus', 'sequencing', 'metagenomics', 'transcriptome',
    'proteome', 'significance', 'variance', 'regression', 'correlation', 'sampling', 'coverage',
    'sensitivity', 'specificity', 'robustness', 'baseline', 'benchmark', 'dataset', 'evaluation',
    'replication', 'validation', 'estimation', 'distribution', 'richness', 'composition', 'mechanism',
    'pathway', 'network', 'cluster', 'clustering', 'inference', 'bootstrapping', 'bootstrap',
    'monophyletic', 'paraphyletic', 'polyphyletic', 'synapomorphy', 'apomorphy', 'homology',
    'homoplasy', 'ortholog', 'paralog', 'locus', 'loci', 'mutation', 'selection', 'drift',
    'introgression', 'hybridization', 'speciation', 'extinction', 'migration', 'vicariance',
    'biogeographic', 'palaeontological', 'paleontological', 'morphospace', 'ontogenetic', 'allometry',
    'sexual', 'dimorphism', 'trimorphism', 'mandible', 'thorax', 'elytra', 'larva', 'larvae', 'adult',
    'allotype', 'lectotype', 'neotype', 'topotype', 'genitalia', 'taxonomic', 'systematics',
    'nomenclature', 'synonymy', 'revision', 'conspecific', 'interspecific', 'intraspecific',
    'subspecies', 'morphospecies', 'cryptic', 'sibling', 'complex'
}


def parse_num(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0


def clean_cn(text):
    text = re.sub(r'\[[^\]]{1,12}\]\s*', '', text)
    text = text.replace('\\n', ' ').replace('\t', ' ').strip()
    parts = re.split(r'[,，;；]\s*', text)
    out = []
    for part in parts:
        part = part.strip(' .。;；')
        if part and part not in out:
            out.append(part)
    return out[:5]


def parse_translation(row):
    raw = (row.get('translation') or '').strip()
    if not raw:
        return []
    raw = raw.replace('\\r\\n', '\n').replace('\\n', '\n').replace('\\r', '\n')
    groups = []
    seen = set()
    for line in raw.splitlines():
        line = re.sub(r'\[[^\]]{1,12}\]\s*', '', line).strip()
        if not line:
            continue
        match = re.match(r'^([a-z]{1,6}\.)\s*(.+)$', line, re.I)
        if match:
            pos = match.group(1).rstrip('.').lower()
            body = match.group(2)
        else:
            pos = (row.get('pos') or '').split(':')[0].split('/')[0] or '释义'
            body = line
        terms = clean_cn(body)
        if not terms:
            continue
        key = (pos, tuple(terms))
        if key in seen:
            continue
        seen.add(key)
        groups.append([pos, terms])
        if len(groups) >= 6:
            break
    return groups


def main():
    if not EC_PATH.exists():
        raise SystemExit('ECDICT CSV not found: ' + str(EC_PATH))
    selected = {}
    forms = {}
    with EC_PATH.open(encoding='utf-8', newline='') as source:
        for row in csv.DictReader(source):
            word = (row.get('word') or '').strip()
            if not word:
                continue
            key = word.lower()
            if not (row.get('translation') or '').strip():
                continue
            bnc = parse_num(row.get('bnc'))
            frq = parse_num(row.get('frq'))
            tag = (row.get('tag') or '').strip()
            oxford = (row.get('oxford') or '').strip()
            collins = (row.get('collins') or '').strip()
            keep = (tag or oxford or collins
                    or (bnc and bnc <= 60000)
                    or (frq and frq <= 60000)
                    or key in freekeys
                    or key in seed)
            if not keep:
                continue
            meanings = parse_translation(row)
            if not meanings:
                continue
            phonetic = (row.get('phonetic') or '').strip()
            if phonetic and not phonetic.startswith('/'):
                phonetic = '/' + phonetic + '/'
            selected[key] = [word, phonetic, meanings]
            exchange = (row.get('exchange') or '').strip()
            if exchange:
                for item in exchange.split('/'):
                    if ':' not in item:
                        continue
                    typ, form = item.split(':', 1)
                    form = form.strip().lower()
                    if typ in {'p', 'd', 'i', '3', 's', 'r', 't'} and form and form != key:
                        forms.setdefault(form, key)
                    elif typ in {'0', '1'} and form and form != key:
                        forms.setdefault(key, form)

    forms = {
        form: base for form, base in forms.items()
        if form not in selected and (base in selected or base in freekeys)
    }
    payload = {
        'version': 1,
        'source': 'ECDICT',
        'license': 'MIT',
        'entries': selected,
        'forms': forms,
    }
    target = ROOT / 'vendor/dict/ecdict-academic.json'
    target.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(',', ':')),
        encoding='utf-8'
    )
    size_mib = target.stat().st_size / 1024 / 1024
    print('entries:', len(selected), 'forms:', len(forms), 'size:', round(size_mib, 2), 'MiB')


if __name__ == '__main__':
    main()