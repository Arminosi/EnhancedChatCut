import type { TextGradient, TextRun } from '../../shared/jianying';
import type { TimelineItem } from '../editor/types';

const clamp = (v: number) => Math.min(1, Math.max(0, v));
export const hex = (color: number[]) =>
  '#' + color.slice(0, 3).map(v => Math.round(clamp(v) * 255).toString(16).padStart(2, '0')).join('');
export const channels = (color: string) =>
  [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255);

export function normalizeGradient(g: TextGradient): Required<TextGradient> {
  return {
    color: g.color,
    mode: g.mode ?? 'all',
    angle: g.angle ?? 0,
    alpha: g.color.map((_, i) => clamp(g.alpha?.[i] ?? 1)),
    percent: g.color.map((_, i) => clamp(g.percent?.[i] ?? i / Math.max(1, g.color.length - 1))),
  };
}

export function gradientCss(g: TextGradient) {
  const { angle, color, percent, alpha } = normalizeGradient(g);
  // Jianying uses screen coordinates (0 points right, 90 down). CSS starts at the top.
  const stops = color.map((c, i) => hex(c) + Math.round(alpha[i] * 255).toString(16).padStart(2, '0') +
    ' ' + percent[i] * 100 + '%');
  return 'linear-gradient(' + (angle + 90) + 'deg,' + stops.join(',') + ')';
}

// Overrides live in normal text properties so undo, split and project persistence
// use the same path as the rest of the text inspector. Null means a solid fill.
export function textRuns(item: TimelineItem): TextRun[] {
  const runs = item.jianying?.segment.runs;
  const overrides = item.props?.textGradients as Record<string, TextGradient | null> | undefined;
  const source = runs?.length ? runs : [{}];
  const colors = item.props?.textRunColors as Record<string,string> | undefined;
  if (!overrides && !colors) return source;
  return source.map((run, i) => {
    if (colors?.[i] && !overrides?.[i]) return {...run,color:channels(colors[i]),gradient:null};
    if (!overrides || !Object.hasOwn(overrides, i)) return run;
    const gradient = overrides[i];
    return { ...run, gradient, color: gradient ? undefined :
      (i === 0 ? channels(String(item.props?.color ?? '#ffffff')) : run.color ?? run.gradient?.color[0]) };
  });
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
export const glyphs = (text: string) => Array.from(segmenter.segment(text), g => g.segment);
