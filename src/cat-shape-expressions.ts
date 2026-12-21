/**
 * Fast FFmpeg grayscale reveal masks (`alphamerge` + `overlay`) and RGBA `geq`
 * overlay expressions for `cateye`, `catpaw`, and `cathead`, sharing exact
 * geometry constants and pixel-center `(X+0.5)/W, (Y+0.5)/H` sampling with
 * `cat-shapes.ts`. Evaluating both masks on compact grids and upscaling
 * bilinearly avoids per-pixel 1080p/1440p AVExpr bottlenecks while producing
 * smooth anti-aliased transition edges.
 */

import { PAW_CLAWS, PAW_LOBES, type RotatedEllipse } from './cat-shapes'

const UX = '((X+0.5)/W)'
const VY = '((Y+0.5)/H)'

function scaleExpr(aspect: number, p: string): string {
  const boost = `(1.35*${p}*pow(max(0,1-${p}/0.36),2))`
  return `((0.018+pow(${p},2)*4.7+${boost})*${Math.min(1, aspect).toFixed(4)})`
}

function pawLobeD2Expr(px: string, py: string, e: RotatedEllipse): string {
  const c = Math.cos(e.rot).toFixed(4)
  const s = Math.sin(e.rot).toFixed(4)
  const dx = `(${px}-(${e.cx}))`
  const dy = `(${py}-(${e.cy}))`
  return `(pow((${dx}*${c}+${dy}*${s})/${e.rx},2)+pow((-${dx}*${s}+${dy}*${c})/${e.ry},2))`
}

function maskLumHitMiss(hit: string, p: string): string {
  const entry = `clip(${p}/0.06,0,1)`
  const tail = `clip((${p}-0.78)/0.22,0,1)`
  return `round(255*if(${hit},${entry},${tail}))`
}

/** Grayscale reveal mask (0..255) for the dilating feline pupil (`cateye`). */
export function catEyeMaskLumExpr(p: string, aspectRatio: number): string {
  const fit = Math.min(1, aspectRatio).toFixed(4)
  const ex = `((${UX}-0.5)*${aspectRatio.toFixed(4)}/${fit})`
  const ey = `((${VY}-0.5)/${fit})`
  const eyeH = `(0.045+0.30*min(1,${p}*2.15)+pow(${p},2)*1.15)`
  const pW = `(0.028+pow(${p},2.05)*1.95)`
  const pH = `min(${eyeH}*0.96,0.22+${p}*1.55)`
  const hit = `(lt(abs(${ey}),${pH})*lt(abs(${ex}),${pW}*max(0,1-pow(${ey}/${pH},2))))`
  return maskLumHitMiss(hit, p)
}

/** Grayscale reveal mask (0..255) for the sculpted paw with late-stage pad merge (`catpaw`). */
export function catPawMaskLumExpr(p: string, aspectRatio: number): string {
  const s = scaleExpr(aspectRatio, p)
  const dx0 = `((${UX}-0.5)*${aspectRatio.toFixed(4)}/${s})`
  const dy0 = `((${VY}-0.5)/${s})`
  // Small-angle polynomial matches cos/sin(tilt) within 0.0001 rad for |tilt| <= 0.16.
  const tilt = `(-0.16*(1-${p}))`
  const ct = `(1-0.5*pow(${tilt},2))`
  const px0 = `(ld(0)*${ct}-ld(1)*${tilt})`
  const py0 = `(ld(0)*${tilt}+ld(1)*${ct})`
  const init = `st(0,${dx0});st(1,${dy0});st(2,${px0});st(3,${py0});`
  const mergeK = `(1+3.5*max(0,${p}-0.48))`
  const boundR2 = `pow(0.58*sqrt(${mergeK}),2)`
  const hit = `(lt(pow(ld(0),2)+pow(ld(1),2),${boundR2})*(${PAW_LOBES.map((lobe) => `lt(${pawLobeD2Expr('ld(2)', 'ld(3)', lobe)},${mergeK})`).join('+')}))`
  return `${init}${maskLumHitMiss(hit, p)}`
}

/** Grayscale reveal mask (0..255) for the sculpted cheek-tufted neon cat head (`cathead`). */
export function catHeadMaskLumExpr(p: string, aspectRatio: number): string {
  const s = scaleExpr(aspectRatio, p)
  const ax = `abs((${UX}-0.5)*${aspectRatio.toFixed(4)}/${s})`
  const py = `((${VY}-0.5)/${s})`
  const cranium = `lt(pow(${ax}/0.34,2)+pow((${py}-0.03)/0.29,2),1)`
  const chin = `lt(pow(${ax}/0.25,2)+pow((${py}-0.165)/0.215,2),1)`
  const earT = `((${py}+0.52)/0.48)`
  const ear = `(gt(${py},-0.52)*lt(${py},-0.04)*gt(${ax},0.29-${earT}*0.22)*lt(${ax},0.29+${earT}*0.08))`
  const tuft1 = `(gt(${py},0.02)*lt(${py},0.13)*lt(${ax},0.44-abs(${py}-0.075)*2.1))`
  const tuft2 = `(gt(${py},0.11)*lt(${py},0.22)*lt(${ax},0.40-abs(${py}-0.165)*2.2))`
  const hit = `(lt(${ax},0.48)*gt(${py},-0.55)*lt(${py},0.42)*(${cranium}+${chin}+${ear}+${tuft1}+${tuft2}))`
  return maskLumHitMiss(hit, p)
}

/** FFmpeg RGBA `geq` expressions for the striated emerald-gold predator Cat Eye overlay. */
export function catEyeOverlayExprs(p: string, aspect: number): { r: string; g: string; b: string; a: string } {
  const fit = Math.min(1, aspect).toFixed(4)
  const ex = `((${UX}-0.5)*${aspect.toFixed(4)}/${fit})`
  const ey = `((${VY}-0.5)/${fit})`
  const env = `sin(PI*${p})`
  const portraitMix = Math.max(0, Math.min(1, (1 - aspect) / 0.43)).toFixed(4)
  const eyeW = `((0.54+pow(${p},2)*1.55)*(1-0.25*${portraitMix}*clip((0.50-${p})/0.32,0,1)))`
  const eyeH = `(0.045+0.30*min(1,${p}*2.15)+pow(${p},2)*1.15)`
  const tx = `(abs(${ex})/${eyeW})`
  const swoop = `(${ey}+pow(${tx},2)*0.045*${eyeH})`
  const lidY = `(${eyeH}*max(0.001,1-pow(${tx},2)))`
  const lidRatio = `(abs(${swoop})/${lidY})`
  const pW = `(0.028+pow(${p},2.05)*1.95)`
  const pH = `min(${eyeH}*0.96,0.22+${p}*1.55)`
  const pEdge = `(${pW}*max(0,1-pow(${ey}/${pH},2)))`
  const pupilCov = `(lt(abs(${ey}),${pH})*clip(0.5+(${pEdge}-abs(${ex}))*min(W,H),0,1))`
  const outsidePupil = `(1-${pupilCov})`
  const inAlmond = `(lt(${tx},1)*lt(${lidRatio},1))`
  const inLiner = `(lt(${tx},1.12)*gte(${lidRatio},1)*lt(${lidRatio},1.07))`
  const inAura = `(lt(${tx},1.12)*gte(${lidRatio},1.07)*lt(${lidRatio},1.28))`
  const fibers = `(0.5+0.5*sin(atan2(${ey},${ex})*24+sin(atan2(${ey},${ex})*6)*1.6+hypot(${ex}*0.85,${ey}*1.15)/max(0.2,${eyeH})*11))`
  const gEdge = `(${pW}*max(0,1-pow(0.30*${eyeH}/${pH},2)))`
  const gx = `(-(0.75*${gEdge}+0.25*0.856*${eyeW}))`
  const gy = `(-0.30*${eyeH})`
  const gFade = `(clip((0.76-${p})/0.26,0,1)*clip((0.856*${eyeW}-${gEdge})/(0.14*${eyeW}),0,1))`
  const glint = `(exp(-(pow(${ex}-${gx},2)+pow(${ey}-${gy},2))/(0.0036*pow(${eyeW},2)+0.0004))*${gFade})`
  const limbal = `clip((${lidRatio}-0.74)/0.26,0,1)`
  const gold = `(clip(1-(abs(${ex})-${pEdge})/max(0.05,${eyeW}*0.28),0,1)*(1-${limbal}))`
  return {
    r: `if(${inAlmond},clip((28+${fibers}*74+${gold}*215)*(1-${limbal}*0.65)+${glint}*255,0,255),if(${inLiner},10,120))`,
    g: `if(${inAlmond},clip((155+${fibers}*95+${gold}*75)*(1-${limbal}*0.45)+${glint}*255,0,255),if(${inLiner},24,255))`,
    b: `if(${inAlmond},clip((48+(1-${fibers})*42+${limbal}*36)*(1-${gold}*0.55)+${glint}*255,0,255),if(${inLiner},18,92))`,
    a: `if(${inAlmond},clip((240-${limbal}*26)*min(1,${env}*1.7)*${outsidePupil},0,255),if(${inLiner},clip(235*${env}*1.5*${outsidePupil},0,255),if(${inAura},clip((1-(${lidRatio}-1)/0.28)*200*${env}*${outsidePupil},0,255),0)))`
  }
}

/** FFmpeg RGBA `geq` expressions for the sculpted Paw outline, curved claws, and stamp ring. */
export function catPawOverlayExprs(p: string, aspect: number): { r: string; g: string; b: string; a: string } {
  const s = scaleExpr(aspect, p)
  const dx0 = `((${UX}-0.5)*${aspect.toFixed(4)}/${s})`
  const dy0 = `((${VY}-0.5)/${s})`
  const tilt = `(-0.16*(1-${p}))`
  const ct = `(1-0.5*pow(${tilt},2))`
  const px0 = `(ld(0)*${ct}-ld(1)*${tilt})`
  const py0 = `(ld(0)*${tilt}+ld(1)*${ct})`
  const init = `st(0,${dx0});st(1,${dy0});st(2,${px0});st(3,${py0});`
  const r2 = '(pow(ld(0),2)+pow(ld(1),2))'
  const mergeK = `(1+3.5*max(0,${p}-0.48))`
  const normD2 = `(${PAW_LOBES.map((lobe) => pawLobeD2Expr('ld(2)', 'ld(3)', lobe)).reduce((acc, item) => `min(${acc},${item})`)}/${mergeK})`
  const env = `sin(PI*${p})`
  const haloBound = `(0.62*sqrt(${mergeK}))`
  const halo = `if(lt(${r2},pow(${haloBound},2)),if(lt(${normD2},1),0,clip((1.56-${normD2})/0.56,0,1)),0)`
  const clawFade = `clip((0.64-${p})/0.16,0,1)`
  const clawCore = PAW_CLAWS.map(([cx, cy, rot]) => {
    const c = Math.cos(rot).toFixed(4)
    const sn = Math.sin(rot).toFixed(4)
    const lx = `((ld(2)-(${cx}))*${c}+(ld(3)-(${cy}))*${sn})`
    const ly = `(-(ld(2)-(${cx}))*${sn}+(ld(3)-(${cy}))*${c})`
    const t = `((${ly}+0.095)/0.14)`
    const curve = `abs(${lx}-0.018*pow(1-${t},2))`
    const halfW = `(0.008+${t}*0.036)`
    return `(gt(${ly},-0.095)*lt(${ly},0.045)*clip(1.35-${curve}/${halfW},0,1))`
  }).reduce((acc, item) => `max(${acc},${item})`)
  const claw = `if(gt(${clawFade},0.01)*lt(ld(3),0.05)*gt(ld(3),-0.56)*lt(abs(ld(2)),0.56),${clawCore}*${clawFade},0)`
  const ringEnv = `(clip((${p}-0.22)/0.14,0,1)*clip((0.58-${p})/0.22,0,1))`
  const ring = `if(gt(${ringEnv},0.01),exp(-pow((sqrt(${r2})-(0.56+${p}*0.46))/0.042,2))*(0.65+0.35*cos(atan2(ld(3),ld(2))*8))*0.72*${ringEnv},0)`
  const isRingZone = `gt(${r2},pow(0.50*sqrt(${mergeK}),2))`
  return {
    r: '255',
    g: `${init}if(gt(${claw},0.08),232,if(${isRingZone},162,115))`,
    b: `${init}if(gt(${claw},0.08),246,if(${isRingZone},222,196))`,
    a: `${init}if(gt(${claw},0.08),clip(235*${clawFade}*${env}*1.3,0,255),clip(max(${halo}*242*${env}*1.25,${ring}*255),0,255))`
  }
}

function tuftDistExpr(ax: string, py: string, slope: number, base: number, centerY: number): string {
  const dy = `abs(${py}-${centerY})`
  return `max(${dy}-0.055,${ax}-${base}+${slope}*${dy})`
}

/** FFmpeg RGBA `geq` expressions for the Neon Cat outline, cheek tufts, face, and curved whiskers. */
export function catHeadOverlayExprs(p: string, aspect: number): { r: string; g: string; b: string; a: string } {
  const s = scaleExpr(aspect, p)
  const ax = `abs((${UX}-0.5)*${aspect.toFixed(4)}/${s})`
  const py = `((${VY}-0.5)/${s})`
  const env = `sin(PI*${p})`
  const h = `(1/(min(W,H)*${s}))`
  const cranD = `hypot(${ax}/0.34,(${py}-0.03)/0.29)`
  const chinD = `hypot(${ax}/0.25,(${py}-0.165)/0.215)`
  const earT = `((${py}+0.52)/0.48)`
  const earIn = `(0.29-${earT}*0.22)`
  const earOut = `(0.29+${earT}*0.08)`
  const earMargin = `min(min(${ax}-${earIn},${earOut}-${ax}),min(${py}+0.52,-0.04-${py}))`
  const dTuft = `(2.8*min(${tuftDistExpr(ax, py, 2.1, 0.44, 0.075)},${tuftDistExpr(ax, py, 2.2, 0.4, 0.165)}))`
  const rimDist = `min(min(${cranD}-1,${chinD}-1),min(-2.6*${earMargin},${dTuft}))`
  const inInnerEar = `(gt(${py},-0.43)*lt(${py},-0.14)*gt(${ax},${earIn}+0.048)*lt(${ax},${earOut}-0.035))`
  const rimAlpha = `if(lt(${ax},0.62)*gt(${py},-0.64)*lt(${py},0.52),if(lt(${rimDist},0),0,clip(1-${rimDist}/0.20,0,1)*0.95*${env}*1.25),0)`

  const w = `(${ax}-0.36)`
  const minW = `min(min(abs(${py}-(0.02-0.18*${w}+0.25*pow(${w},2))),abs(${py}-(0.095+0.03*${w}-0.12*pow(${w},2)))),abs(${py}-(0.165+0.22*${w}-0.18*pow(${w},2))))`
  const whiskCore = `if(gt(${ax},0.36)*lt(${ax},0.82)*gt(${py},-0.14)*lt(${py},0.36)*gt(${dTuft},0),clip(1-${minW}/max(0.022,0.7*${h}),0,1),0)`
  const whiskAlpha = `(${whiskCore}*clip((0.82-${ax})/0.12,0,1)*0.96*${env}*1.25)`

  const faceCutoff = aspect < 1 ? '0.64' : '0.58'
  const faceFade = `(clip((${faceCutoff}-${p})/0.22,0,1)*min(1,${env}*1.5))`
  const ex = `(${ax}-0.14)`
  const ey = `(${py}-0.01+${ex}*0.28)`
  const eyeD2 = `(pow(${ex}/0.075,2)+pow(${ey}/0.036,2))`
  const inEye = `(gt(${faceFade},0.02)*lt(${eyeD2},1.35))`
  const slitW = `max(0.013,0.55*${h})`
  const inSlit = `(${inEye}*lt(abs(${ex}),${slitW})*lt(abs(${ey}),0.032))`
  const inNose = `(gt(${faceFade},0.02)*gt(${py},0.095)*lt(${py},0.145)*lt(${ax},(0.145-${py})*0.85))`
  const mouthR2 = `(pow(${ax}-0.055,2)+pow(${py}-0.165,2))`
  const mouthHalf = `max(0.014,0.55*${h})`
  const inMouth = `(gt(${faceFade},0.02)*gt(${py},0.165)*lt(${ax},0.115)*lt(abs(sqrt(${mouthR2})-0.055),${mouthHalf}))`
  const rimGrad = `clip((hypot(${ax}/0.37,(${py}-0.04)/0.37)-0.92)/0.26,0,1)`

  return {
    r: `if(${inInnerEar},24,if(${inSlit},16,if(${inEye},185,if(${inNose},255,if(${inMouth},0,if(gt(${whiskCore},0.02),clip(65+${whiskCore}*145,0,255),clip(255*(1-${rimGrad})+18*${rimGrad},0,255)))))))`,
    g: `if(${inInnerEar},242,if(${inSlit},24,if(${inEye},255,if(${inNose},72,if(${inMouth},242,if(gt(${whiskCore},0.02),255,clip(46*(1-${rimGrad})+240*${rimGrad},0,255)))))))`,
    b: `if(${inInnerEar},255,if(${inSlit},30,if(${inEye},58,if(${inNose},205,if(${inMouth},255,if(gt(${whiskCore},0.02),clip(235-${whiskCore}*165,0,255),clip(212*(1-${rimGrad})+255*${rimGrad},0,255)))))))`,
    a: `if(${inInnerEar},clip(185*${env}*clip((0.76-${p})/0.28,0,1),0,255),if(${inSlit},clip(218*${faceFade},0,255),if(${inEye},clip(clip((1.35-${eyeD2})/0.75,0,1)*235*${faceFade},0,255),if(${inNose},clip(235*${faceFade},0,255),if(${inMouth},clip(225*${faceFade},0,255),clip(max(${whiskAlpha},${rimAlpha})*255,0,255))))))`
  }
}
