// No paths, arbitrary MCP methods or executable names in the renderer API.
export interface MaskRect {
  width?:number; height?:number; centerX?:number; centerY?:number; rotation?:number; roundCorner?:number; feather?:number;
}
export interface TextGradient {
  angle?:number;
  mode?:string;
  color:number[][];
  percent?:number[];
  alpha?:number[];
}
export interface TextRun {
  range?:number[]; size?:number; bold?:boolean; italic?:boolean; font?:string; color?:number[];
  gradient?:TextGradient|null;
  shadows?:{angle?:number;alpha?:number;distance?:number;diffuse?:number;color?:number[]}[];
}
type XY = {x:number;y:number};
export interface Grade {
  temperature?:number; tone?:number; saturation?:number; natural_saturation?:number;
  curves?:Record<string,{anchor:XY;left_control?:XY;right_control?:XY}[]>;
  wheels?:Record<string,Record<string,number>>;
  hsl?:{hsl_color_type:number;hue?:number;lightness?:number;saturation?:number}[];
}
export interface Segment {
  brush?:{flag:number;feather:number;expansion:number;frames?:[number,string][]};
  processed?:'enhanced'|'reverse';
  derivative?:string;
  motionBlur?:number;
  tracking?:{width:number;height:number;center_x:number;center_y:number};
  grade?:Grade;
  corners?:Record<string,number>;
  shadow?:{angle:number; distance:number; color:string;alpha:number;ambiguity:number};
  stroke?:{color:number[];effects_adjust_size:number;effects_adjust_alpha:number};
  voice?:{text_id?:string;tone_type?:string;tone_speaker?:string;tone_effect_name?:string};
  words?:{text:string[];start_time:number[];end_time:number[]};
  runs?:TextRun[];
  fixedWidth?:number;
  letterSpacing?:number;
  trackOrderMode?:boolean;
  id: string;
  track_id: string;
  asset_id: string;
  kind: string;
  timeline_start_us: number;
  timeline_duration_us: number;
  source_range?: { start: number; duration: number } | null;
  volume: number;
  keyframes?: { property_type: string; keyframe_list?: {time_offset?:number; values:number[];left_control?:XY;right_control?:XY;curveType?:string}[] }[];
  speed?: number;
  visible?: boolean;
  child?: string;
  render_index?: number;
  placement?: { scale?: {x?:number;y?:number}; transform?: {x?:number;y?:number}; rotation?:number; alpha?:number };
  style?: { size?:number; alpha?:number; color?:number[]; gradient?:number[][]; bold?:boolean };
  effect?: { masks?:MaskRect[]; name:string; params:Record<string,number> };
  mask?: MaskRect & { name:string; points?:{x:number;y:number}[]; width?:number; height?:number; centerX?:number; centerY?:number; rotation?:number };
  audio_fade?: {fade_in_duration?:number;fade_out_duration?:number};
  animations?: {name:string; type:string; start?:number; duration:number}[];
  text?: string;
  origin?: string;
}
export interface Snapshot {
  revision: string;
  session_id: string;
  fps: number;
  canvas: { width: number; height: number };
  tracks: { id: string; kind: string; name?: string; muted?: boolean }[];
  segments: Segment[];
}
export interface SequenceData extends Omit<Snapshot, 'revision'|'session_id'> {
  name: string;
  duration_us: number;
}
export interface Layout {
  main: SequenceData;
  children: Record<string, SequenceData>;
}
export interface Source {
  layout?: Layout;
  token: string;
  name: string;
  snapshot: Snapshot;
  files: string[];
  suggestions: [string, string][];
}
export interface LinkedFile {
  assetId: string;
  name: string;
  src: string;
  hash: string;
}
export interface Link {
  segment: string;
  item: string;
  track: string;
  start: number;
  length: number;
  srcIn?: number;
  rate?: number;
  childId?: string;
  effect?: boolean;
  hidden?: boolean;
  asset?: string;
}
export interface ClipState {
  item:string; timeline:string; sequence:string; id:string; type:string; fps:number;
  material?:string; asset?:string; exactStart?:number; exactEnd?:number; fields:Record<string,unknown>;
}
export interface Edit { id:string; sequence:string; fields:Record<string,unknown>; remove?:boolean; clone?:string }
export interface Binding {
  publication?: { name?: string; error?: string };
  clips?:ClipState[];
  orders?:Record<string,string[]>;
  name: string;
  timeline: string;
  links: Link[];
  snapshot: Snapshot;
  last?: string;
}
export type Change = { edit?:Edit; after?:ClipState; id: string; value: string | number };
export interface JianyingApi {
  select(): Promise<Source | null>;
  addFolder(token: string): Promise<Source>;
  resolve(token: string, choices: [string, string][]): Promise<LinkedFile[]>;
  attach(token: string, project: string, timeline: string, links: Link[], clips?: ClipState[]): Promise<void>;
  binding(project: string): Promise<Binding | null>;
  commit(project: string, revision: string, edits: Change[]): Promise<Binding | null>;
  rollback(project: string, revision: string): Promise<Binding | null>;
  publish(project: string, revision: string): Promise<Binding | null>;
  reveal(project: string): Promise<void>;
}
export function mediaKind(kind: string) {
  if (kind === 'video') return 'video';
  if (kind === 'photo' || kind === 'sticker') return 'image';
  if (['audio', 'sound', 'extract_music', 'text_to_audio', 'video_original_sound'].includes(kind)) return 'audio';
}
export function operation(s: Segment) {
  if (s.kind === 'text') return 'text.update';
  if (s.kind === 'subtitle' && s.origin === 'imported') return 'subtitle.update_cues';
  if (['audio', 'video'].includes(mediaKind(s.kind) ?? '') && s.volume >= 0 && s.volume <= 1 &&
      !s.keyframes?.some(k => k.property_type === 'KFTypeVolume')) return 'audio.volume';
}
