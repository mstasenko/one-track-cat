// Expanded from the scalar equations in stray-transitions.ts. See the control-plane tests.
import type { StrayTransitionEffect } from './stray-transitions'

const x = '(X+0.5)'
const y = '(Y+0.5)'

interface Channels { m: string; key: string; palette: number[]; alpha: string }

function digitize(p: string, w: number, h: number): Channels {
  const dx = `(mod((${x}+7),14)-7)`
  const dy = `(mod((${y}+4),8)-4)`
  const ex = `(mod(${x},14)-7)`
  const ey = `(mod(${y},8)-4)`
  const k = `max((14*abs(${dy})),((12*abs(${dx}))+(7*abs(${dy}))))`
  const l = `max((14*abs(${ey})),((12*abs(${ex}))+(7*abs(${ey}))))`
  const cx = `(${x}-if(lte(${k},${l}),${dx},${ex}))`
  const cy = `(${y}-if(lte(${k},${l}),${dy},${ey}))`
  const index = `mod(((((${cx}*3)+(${cy}*5))+(${cx}*${cy}))+1235),11)`
  const s = `((((${w}+(0.3125*${h}))+32)*${p})-16)`
  const d = `((${s}-${x})-(0.3125*${y}))`
  const m = `(128+(94*(((${s}-${cx})-(0.3125*${cy}))+((${index}-5)*0.75))))`
  const beam = `(4+(${y}*0.145))`
  const f = `max(0,(1-(abs(${d})/${beam})))`
  const rim = `gte(min(${k},${l}),43)`
  const j = `floor((${y}+(43*${p})))`
  const mote = `lt(mod((((floor(${x})*27)+(${j}*43))+(floor(${x})*${j})),97),3)`
  const core = `(255-(94*abs(${d})))`
  const chip = `(${f}*if(${rim},251,(62+(11*${index}))))`
  const dust = `if(${mote},(255-(abs((${d}+3))*9)),0)`
  const alpha = `if(gt(abs(${d}),32),0,max(${core},max(${chip},${dust})))`
  const tint = `if(max(lt(abs(${d}),1.2),${mote}),48,if(${rim},96,144))`
  const mask = `if(gt(abs(${d}),12),255*gt(${d},0),${m})`
  const key = `if(gt(abs(${d}),32),0,${tint})`
  return { m: mask, key, palette: [0xd5ffff, 0x18faff, 0x008aff], alpha }
}

function defluxor(p: string, w: number, h: number): Channels {
  const r = `hypot((${x}-(${w}/2)),(${y}-(${h}/16)))`
  const reach = `hypot((${w}/2),((${h}*15)/16))`
  const s = `(((${reach}+24)*(${p}+((0.375*${p})*(1-${p}))))-12)`
  const d = `(${s}-${r})`
  const m = `(128+(78*${d}))`
  const pulse = `max(0,(1-(abs((${p}-0.375))*5)))`
  const seed = `mod(((((floor(${x})*19)+(floor(${y})*47))+(floor(${x})*floor(${y})))+(floor((${p}*36))*31)),89)`
  const spark = `min(lt(${seed},6),lt(abs((${d}+2)),(4+mod((${seed}*7),13))))`
  const arc = `abs(((${d}+mod((((floor((${x}/2))*3)+floor((${y}/2)))+floor((${p}*27))),5))-2))`
  const plasma = `max((236-(82*${arc})),(197-(20*abs(${d}))))`
  const fringe = `(${pulse}*(218-(98*abs((${d}+5)))))`
  const alpha = `if(gt(abs(${d}),19),0,if(${spark},255,max(${plasma},${fringe})))`
  const tint = `if(max(${spark},lt(${arc},0.75)),48,if(lt(${d},(-3)),96,if(lt(${d},1.5),144,192)))`
  const key = `if(gt(abs(${d}),19),0,${tint})`
  return { m, key, palette: [0xffdeff, 0x764dff, 0xff23cf, 0x9d26ff], alpha }
}

function neon(p: string, w: number, h: number): Channels {
  const lane = `if(gt(${w},${h}),20,18)`
  const i = `floor((${x}/${lane}))`
  const a = `abs((mod(${x},${lane})-(${lane}/2)))`
  const j = `mod(((${i}*3)+1),7)`
  const z = `if(lt(mod(${i},2),1),${y},(${h}-${y}))`
  const d = `(((((${h}+72)*${p})-12)-(${j}*8))-${z})`
  const m = `(128+(76*${d}))`
  const b = `abs(${d})`
  const bar = `abs((${b}-8))`
  const box = `min(min(lt(${a},5),lt(${bar},5)),max(gt(${a},3),gt(${bar},3)))`
  const glyph = `max(${box},if(lt(${d},0),min(lt(${a},5),lt(${bar},1)),min(lt(${a},1),lt(${bar},7))))`
  const frame = `max(gt(${a},((${lane}/2)-2)),gt(${b},15))`
  const hum = `if(lt(mod((floor(${y})+floor((${p}*50))),4),1),0.74,1)`
  const flicker = `if(lt(mod((floor((${p}*32))+(${i}*7)),13),2),0.56,1)`
  const sign = `if(lt(${b},17),((if(${glyph},255,if(${frame},218,88))*${flicker})*${hum}),0)`
  const seed = `mod((((floor(${x})*floor(${x}))*3)+(floor(${x})*11)),101)`
  const trail = `mod((((${y}+512)+(${seed}*8))-(${p}*(216+${seed}))),41)`
  const rain = `if(min(lt(${seed},36),lt(${trail},11)),(138-(11*${trail})),0)`
  const alpha = `max(${sign},${rain})`
  const band = `mod(${i},3)`
  const ink = `if(lt(${band},1),48,if(lt(${band},2),96,144))`
  const tint = `if(lt(${b},17),if(${glyph},192,${ink}),${ink})`
  return { m, key: tint, palette: [0xffae32, 0x00f6ea, 0xff3873, 0xfff4d8], alpha }
}

function sentinel(p: string, w: number, h: number): Channels {
  const xx = `(${x}+6)`
  const yy = `(${y}+6)`
  const theta = `((1.8107963267948965*${p})-0.12)`
  const d = `((${xx}*sin(${theta}))-(${yy}*cos(${theta})))`
  const r = `hypot(${xx},${yy})`
  const m = `(128+(152*${d}))`
  const width = `(2+(${r}*0.235))`
  const beam = `if(gt(${d},0),(116*(1-(${d}/${width}))),0)`
  const line = `(255-(abs(${d})*107))`
  const stripe = `if(lt(abs((${d}-${width})),0.73),90,0)`
  const tick = `min(lt(mod(${r},12),1.25),lt(abs((${d}-2)),4))`
  const lock = `min(lt(abs((${r}-(0.63*hypot(${w},${h})))),1.3),lt(abs(${d}),8))`
  const alpha = `if(max(${tick},${lock}),244,max(${line},max(${beam},${stripe})))`
  const tint = `if(max(${tick},${lock}),48,if(lt(${d},1.75),96,144))`
  const key = `if(gt(abs(${d}),48),0,${tint})`
  return { m, key, palette: [0xfff1b4, 0xff711c, 0x22edff], alpha }
}

const programs = { straydigitize: digitize, straydefluxor: defluxor, strayneon: neon, straysentinel: sentinel }

export function strayExpressions(effect: StrayTransitionEffect, frames: number, w: number, h: number) {
  const p = `(floor(clip(N/${frames},0,1)*4096+0.50000001)/4096)`
  const e = `clip((min(${p},1-${p})-1/32)*8,0,1)`
  const off = `lte(min(${p},1-${p}),1/32)`
  const c = programs[effect](p, w, h)
  const byte = (z: string): string => `floor(clip(${z},0,255)+0.50000001)`
  const lit = (z: string): string => `if(${off},0,${z})`
  const mask = `if(${off},255*gt(${p},0.5),${byte(c.m)})`
  const a = lit(byte(`${c.alpha}*${e}*${e}`))
  const lookup = (shift: number): string => c.palette.reduce((tail, rgb, i) =>
    `if(gte(val,${48 * i + 24}),${(rgb >> shift) & 255},${tail})`, '0')
  return { mask, key: lit(c.key), a, r: lookup(16), g: lookup(8), b: lookup(0) }
}
