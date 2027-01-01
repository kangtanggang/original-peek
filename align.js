// Pairs lines of a translation with lines of its original. Works on the stored texts, not on the
// rendered page, so display regexes cannot disturb it. Pure functions, no DOM.

// [translated count, original count, penalty]
const MOVES = [
    [1, 1, 0],
    [1, 2, 0.4], [2, 1, 0.4],
    [1, 3, 0.8], [3, 1, 0.8],
    [2, 2, 1.0],
    [0, 1, 1.6], [1, 0, 1.6],
];
const SMOOTHING = 12; // keeps very short lines from dominating
const BAND = 15;      // how far from the diagonal pairs are looked for
const MIN_LIKENESS = 0.6; // below this a rendered text is not taken for a stored line
const QUOTE = /["“”«»「」『』＂]/;

/** Letters and digits only: the same for a stored line and its rendered form. */
export const keyOf = (text) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** @returns {{text: string, key: string}[][]} paragraphs of lines, without code, tags and notes */
export function parseText(raw) {
    const text = raw
        .replace(/\r/g, '')
        .replace(/(```|~~~)[\s\S]*?(\1|$)/g, '\n')
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, '')
        // Footnotes added by Naratmal have no counterpart in the original
        .replace(/<(sup|small|details)\b[^>]*class="nrt-[\s\S]*?<\/\1>/gi, '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/?[a-z][^>\n]*>/gi, '');
    return text.split(/\n\s*\n/)
        .map(part => part.split('\n')
            .map(line => line.replace(/^\s*(?:>\s*|#{1,6}\s+|[-*+]\s+)*/, '').trim())
            .map(line => ({ text: line, key: keyOf(line) }))
            .filter(line => line.key))
        .filter(part => part.length);
}

const total = (list) => list.reduce((sum, l) => sum + l.text.length, 0);

function groupCost(translated, original, ratio) {
    const lengthGap = Math.abs(Math.log(
        (total(translated) + SMOOTHING) / (total(original) * ratio + SMOOTHING)));
    const quoteGap = translated.some(l => QUOTE.test(l.text)) !== original.some(l => QUOTE.test(l.text));
    return lengthGap + (quoteGap ? 0.5 : 0);
}

/** For each translated item, the indexes of its original items ([] when it has none). */
function alignList(translated, original) {
    const n = translated.length;
    const m = original.length;
    if (!n || !m) return translated.map(() => []);
    if (n === 1) return [original.map((_, j) => j)];
    const ratio = total(translated) / Math.max(1, total(original));

    // Usual case: the translator kept the structure.
    if (n === m) {
        const mean = translated.reduce((sum, l, i) => sum + groupCost([l], [original[i]], ratio), 0) / n;
        if (mean < 0.8) return translated.map((_, i) => [i]);
    }

    const band = BAND + Math.abs(n - m);
    const best = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(Infinity));
    const step = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(null));
    best[0][0] = 0;
    for (let i = 0; i <= n; i++) {
        const middle = Math.round(i * m / n);
        for (let j = Math.max(0, middle - band); j <= Math.min(m, middle + band); j++) {
            for (const [di, dj, penalty] of MOVES) {
                const pi = i - di;
                const pj = j - dj;
                if (pi < 0 || pj < 0 || best[pi][pj] === Infinity) continue;
                const cost = best[pi][pj] + penalty + (di && dj
                    ? groupCost(translated.slice(pi, i), original.slice(pj, j), ratio) : 0);
                if (cost < best[i][j]) {
                    best[i][j] = cost;
                    step[i][j] = [pi, pj];
                }
            }
        }
    }
    const result = translated.map(() => []);
    for (let i = n, j = m; step[i][j];) {
        const [pi, pj] = step[i][j];
        for (let t = pi; t < i; t++) for (let o = pj; o < j; o++) result[t].push(o);
        [i, j] = [pi, pj];
    }
    return result;
}

/**
 * Lines left untranslated (status data, choices) are the same on both sides. They are paired with
 * each other first, so the story around them cannot take them.
 */
function splitAtSameLines(mine, theirs) {
    const once = (list) => {
        const places = new Map();
        list.forEach(({ key }, i) => places.set(key, places.has(key) ? -1 : i));
        return places;
    };
    const [here, there] = [once(mine), once(theirs)];
    const blocks = [];
    let i = 0;
    let j = 0;
    mine.forEach(({ key }, at) => {
        const other = there.get(key) ?? -1;
        if (here.get(key) < 0 || other < j) return;
        blocks.push([mine.slice(i, at), theirs.slice(j, other)], [[mine[at]], [theirs[other]]]);
        [i, j] = [at + 1, other + 1];
    });
    blocks.push([mine.slice(i), theirs.slice(j)]);
    return blocks;
}

/**
 * @returns {{text: string, key: string, original: string[], guess: boolean}[]} The translated lines
 * in order, each with its original lines. guess: no counterpart was found, the nearest is given.
 */
export function pairTexts(translation, source) {
    const left = parseText(translation);
    const right = parseText(source);
    const lines = right.flat();
    if (!lines.length) return [];

    // Equal paragraph counts: pair paragraphs first, so a slip stays inside one paragraph.
    const joined = (parts) => parts.map(part => ({ text: part.map(l => l.text).join(' ') }));
    const [a, b] = [joined(left), joined(right)];
    const straight = left.length === right.length
        && alignList(a, b).every((list, i) => list.length === 1 && list[0] === i);
    const blocks = straight ? left.map((part, i) => [part, right[i]]) : splitAtSameLines(left.flat(), lines);

    const result = blocks.flatMap(([mine, theirs]) => {
        const map = alignList(mine, theirs);
        return mine.map((line, i) => ({ ...line, original: map[i].map(j => theirs[j].text), guess: false }));
    });
    result.forEach((line, i) => {
        if (line.original.length) return;
        line.original = [lines[Math.min(lines.length - 1, Math.floor((i + 0.5) / result.length * lines.length))].text];
        line.guess = true;
    });
    return result;
}

/** Share of letter pairs two keys have in common, 0 to 1. */
function likeness(a, b) {
    if (Math.min(a.length, b.length) < 2) return 0;
    const pairs = new Map();
    for (let i = 1; i < a.length; i++) {
        const pair = a.slice(i - 1, i + 1);
        pairs.set(pair, (pairs.get(pair) ?? 0) + 1);
    }
    let common = 0;
    for (let i = 1; i < b.length; i++) {
        const pair = b.slice(i - 1, i + 1);
        const left = pairs.get(pair) ?? 0;
        if (!left) continue;
        common++;
        pairs.set(pair, left - 1);
    }
    return 2 * common / (a.length + b.length - 2);
}

/**
 * The stored lines a rendered text may come from: all lines equal to it, else those most alike.
 * @returns {{found: object[], exact: boolean}} more than one when lines are equally good
 */
export function findLines(lines, renderedText) {
    const key = keyOf(renderedText);
    if (!key) return { found: [], exact: false };
    const same = lines.filter(line => line.key === key);
    if (same.length) return { found: same, exact: true };
    // A display regex may have added, removed or replaced words: take the lines most alike
    let found = [];
    let score = MIN_LIKENESS;
    for (const line of lines) {
        const value = likeness(key, line.key);
        if (value > score) [found, score] = [[line], value];
        else if (found.length && value === score) found.push(line);
    }
    return { found, exact: false };
}

/** Of several equal lines, the nth one. */
export const nthOf = (found, nth) => found[Math.min(nth, found.length - 1)];

/** Looks up rendered texts only when asked for, each once. */
function lookup(lines, texts) {
    const keys = texts.map(keyOf);
    const results = [];
    const get = (i) => results[i] ??= findLines(lines, texts[i]);
    /** Place of a text that can only be one line, else -1. */
    const surePlace = (i) => {
        const { found, exact } = get(i);
        if (found.length === 1) return lines.indexOf(found[0]);
        if (!exact || keys.filter(key => key === keys[i]).length !== found.length) return -1;
        return lines.indexOf(found[keys.slice(0, i).filter(key => key === keys[i]).length]);
    };
    return { keys, get, surePlace };
}

const isTranslated = (line) => line.original.map(keyOf).join('') !== line.key;

/** Chooses between equally good lines: by the known texts around it, else by order of appearance. */
function choose(lines, index, { keys, get, surePlace }) {
    const { found } = get(index);
    let first = index - 1;
    while (first >= 0 && surePlace(first) < 0) first--;
    let last = index + 1;
    while (last < keys.length && surePlace(last) < 0) last++;
    const before = first < 0 ? -1 : surePlace(first);
    const after = last < keys.length ? surePlace(last) : lines.length;

    const inside = found.filter(line => lines.indexOf(line) > before && lines.indexOf(line) < after);
    if (inside.length === 1) return inside[0];
    // As many texts as stored lines between the known ones: they belong together one by one
    const between = lines.slice(before + 1, Math.max(before + 1, after)).filter(isTranslated);
    const counterpart = between[index - first - 1];
    if (between.length === last - first - 1 && inside.includes(counterpart)) return counterpart;

    const left = inside.length ? inside : found;
    // Order only tells repeats of one line apart, not different lines that happen to be as much alike
    if (left.some(line => line.key !== left[0].key)) return left[0];
    let nth = 0;
    for (let i = inside.length ? first + 1 : 0; i < index; i++) {
        if (get(i).found.includes(left[0])) nth++;
    }
    return nthOf(left, nth);
}

/** Chooses the line for a text that findLines() gives several equally alike lines for. */
export const chooseLine = (lines, texts, index) => choose(lines, index, lookup(lines, texts));

/**
 * Finds a line by its place, for a text too changed to be recognised: the texts right before and
 * after it are known (or it is the first or last), and one stored line is left between them.
 * @param {string[]} texts all rendered lines of the message, in order
 */
export function locateLine(lines, texts, index) {
    const known = lookup(lines, texts);
    const placeOf = (i) => {
        const { found, exact } = known.get(i);
        if (!found.length) return -1;
        if (!exact) return lines.indexOf(found.length > 1 ? choose(lines, i, known) : found[0]);
        return lines.indexOf(nthOf(found, known.keys.slice(0, i).filter(key => key === known.keys[i]).length));
    };
    if (placeOf(index) >= 0) return null;
    const before = index === 0 ? -1 : placeOf(index - 1);
    const after = index === texts.length - 1 ? lines.length : placeOf(index + 1);
    if ((index > 0 && before < 0) || after < 0) return null;

    // Untranslated lines (status data, choices) may be hidden or drawn as a card: not a candidate
    const between = lines.slice(before + 1, after).filter(isTranslated);
    if (between.length !== 1) return null;
    // The original itself is on screen
    const key = keyOf(texts[index]);
    const original = keyOf(between[0].original.join(''));
    if (original.includes(key) || likeness(key, original) > MIN_LIKENESS) return null;
    return between[0];
}
