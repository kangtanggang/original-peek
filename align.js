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
    const blocks = straight ? left.map((part, i) => [part, right[i]]) : [[left.flat(), lines]];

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

/** Finds the stored line a rendered text comes from. nth: which one, when several lines are equal. */
export function findLine(lines, renderedText, nth = 0) {
    const key = keyOf(renderedText);
    if (!key) return null;
    const same = lines.filter(line => line.key === key);
    if (same.length) return same[Math.min(nth, same.length - 1)];
    // A display regex may have added or removed a few characters
    let found = null;
    let score = 0.6;
    for (const line of lines) {
        if (!line.key.includes(key) && !key.includes(line.key)) continue;
        const closeness = Math.min(key.length, line.key.length) / Math.max(key.length, line.key.length);
        if (closeness >= score) [found, score] = [line, closeness];
    }
    return found;
}
