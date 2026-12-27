import type { AvatarLighting } from '@shared/types'

// One cyclic clock and five dimmers feed the lamps, fur and eye reflections.
// Lamp order runs up the left shoulder, over the crown and down the right.
const sets: Record<Exclude<AvatarLighting, 'studio'>, readonly [number, number, number][]> = {
  christmas: [[1, 0.63, 0.15], [1, 0.055, 0.08], [1, 0.59, 0.125], [0.035, 1, 0.445], [0.27, 0.71, 1]],
  cyberpunk: [[0.03, 0.64, 1], [0, 0.92, 1], [0.53, 0.21, 1], [1, 0.055, 0.74], [0.82, 0.075, 1]],
  wizard: [[1, 0.33, 0.035], [1, 0.64, 0.21], [1, 0.73, 0.25], [1, 0.48, 0.07], [1, 0.29, 0.055]],
  'alley-lights': [[1, 0.39, 0.105], [0.035, 0.72, 0.89], [1, 0.62, 0.25], [0.88, 0.095, 0.48], [1, 0.32, 0.09]],
  'angel-glow': [[1, 0.55, 0.14], [1, 0.79, 0.41], [1, 0.95, 0.73], [1, 0.85, 0.59], [1, 0.61, 0.24]],
  'demon-glow': [[1, 0.08, 0.03], [1, 0.29, 0.025], [1, 0.17, 0.035], [1, 0.055, 0.095], [1, 0.4, 0.045]]
}

const modeOrder: readonly Exclude<AvatarLighting, 'studio'>[] = ['christmas', 'cyberpunk', 'wizard', 'alley-lights', 'angel-glow', 'demon-glow']
export const sprites = 96

const clamp01 = (v: number | undefined): number =>
  v !== undefined && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0

export function lightCue({
  lighting, time, rageRim, hypeRim
}: {
  lighting?: AvatarLighting
  time?: number
  rageRim?: number
  hypeRim?: number
}): Float32Array {
  const mode = lighting && lighting !== 'studio' ? modeOrder.indexOf(lighting) + 1 : 0
  const cue = new Float32Array(24)
  if (mode > 0 && lighting && lighting !== 'studio') {
    const t = Number.isFinite(time) ? ((time ?? 0) % 10) * Math.PI / 5 : 0
    cue.set([mode, t])
    sets[lighting].forEach((rgb, i) => {
      const power = 0.79 + 0.176 * Math.cos((i + 3) * t + 2.3 * i) + 0.065 * Math.cos((9 - i) * t - 3.8 * i)
      cue.set([...rgb, power], 4 * i + 4)
    })
  }
  cue[2] = clamp01(rageRim)
  cue[3] = clamp01(hypeRim)
  return cue
}

const lamps = `
uniform highp vec4 cue[6];
vec3 lamp(int i){return cue[i].rgb*cue[i].w;}
`

// World-space normals use +Y down. Two large side lights and a smaller
// top light rake across silhouettes, catching tips and polished edges.
// The light a worn item casts (ItemContext.light, at most one per slot) joins the lamps in the same response:
// itemLights[2i] its centre and body radius, itemLights[2i+1] colour and power. It starts at the edge of the item's
// body, so an item never lights itself, and falls off with the inverse square of the distance beyond.
export const bounce = lamps + `
uniform vec4 itemLights[8];
in vec2 screen;
in vec3 world;
// A uniform test, so frames without an item light skip their loop at no cost.
bool itemLit(){return itemLights[1].w+itemLights[3].w+itemLights[5].w+itemLights[7].w>0.;}
vec3 illuminate(vec3 c,vec3 n,int id,inout float alpha){
  // lit: their light here; facing: as it falls on n; glint: their reflection on metal, or a soft one on the cornea
  // (the sphere of the eye's catchlights, shaders.ts) that shows once the light is in front. Glow and LED parts shine
  // by themselves.
  vec3 lit=vec3(0.),facing=vec3(0.),glint=vec3(0.);
  if(itemLit()&&id!=22&&id!=32){
    vec3 mirror=id==2?normalize(mat3(frame[0].xyz,frame[1].xyz,frame[2].xyz)*vec3((st-.4*D.xy)*.8,1.)):n;
    for(int i=0;i<8;i+=2){
      vec4 at=itemLights[i],tint=itemLights[i+1];
      if(tint.w<=0.)continue;
      vec3 l=at.xyz-world;
      float d=length(l),r=at.w;
      l/=max(d,.001);
      vec3 e=tint.rgb*tint.w*sq(r/max(d,r))*smoothstep(r,1.5*r,d);
      lit+=e;
      facing+=e*sat(dot(n,l));
      glint+=e*shine(mirror,l,id==2?10.:60.);
    }
  }
  float y=smoothstep(-.49,.32,screen.y);
  vec3 left=mix(lamp(2),lamp(1),y),right=mix(lamp(4),lamp(5),y);
  vec3 top=lamp(3);
  if(id==2){
    vec2 p=st-.22*D.xy;
    float l=length((p-vec2(-.40,-.18))*vec2(.84,1.));
    float r=length(p-vec2(.49,.08));
    c+=lamp(2)*(1.24*(1.-smoothstep(.048,.10,l))+.22*exp(-8.*l));
    c+=lamp(4)*(1.08*(1.-smoothstep(.046,.105,r))+.26*exp(-9.*r));
    return c+.05*lit+.8*glint;
  }
  if(id==3||id==10||id==11)return c;
  vec3 nearby=mix(left,right,smoothstep(-.14,.14,screen.x))+lit;
  if(id==4){
    alpha*=1.92;
    return .27*c+1.14*nearby;
  }
  float z=abs(n.z);
  vec3 incidence=max(vec3(-n.x,n.x,-n.y)-.31*z,0.);
  // Reduce spill in recessed areas of the face and under the chin.
  incidence.xy*=.21+.79*smoothstep(.08,.40,screen.x*vec2(-1.,1.));
  incidence.z*=1.-smoothstep(-.57,-.07,screen.y);
  vec3 rim=left*incidence.x+right*incidence.y+top*incidence.z+facing;
  if(cue[0].x>=5.){
    if(id==22)return c;
    if(id==37)return c+.15*rim;
    rim*=id==0||id==8 ? 1.18 : .44;
  }
  float grazing=1.-z;
  vec3 edge=nearby*grazing*grazing;
  if(id==0||id==8){
    float tip=id==8?.85+.82*M.x:.71+.39*layer;
    float grain=id==8?1.:.78+.48*hash(floor(st*1.47)+floor(local.z*1.47)*step(st.y,557.));
    return c*vec3(.94,.94,.98)+grain*tip*(rim*(.31+.63*grazing)+.085*edge);
  }
  if(id==25||id==26){
    float bevel=smoothstep(.61,.93,abs(st.y)*.055);
    alpha=sat(alpha+.27*bevel);
    return c+nearby*(.22+.56*bevel)+.22*edge;
  }
  if(id==5){
    float bevel=smoothstep(.86,.99,length(st));
    alpha=sat(alpha+.24*bevel);
    return c+nearby*(.09+.81*bevel)+.36*edge;
  }
  float metal=(id==7||id==27||id==31)?1.:0.;
  if(id==33)return c+nearby*.105*smoothstep(.4,.96,abs(screen.x));
  if(id==32)return mix(c,nearby,.22);
  // Feathers (37), teeth (38) and the cloth rows 39 to 42 take the default strength.
  float strength=(id>=30&&id<=36)?.51:(id==1||id==9)?.16:.67;
  return c+strength*(rim*(.38+.59*grazing)+edge*(.22+.42*metal))+.5*metal*glint;
}
`

// A full-frame glow followed by instanced, soft-edged lens discs. All quads
// use the same analytic fade in screen space, including the drifting embers.
export const backdropVertex = `#version 300 es
precision highp float;
${lamps}
uniform vec4 viewScale;
out vec2 screen,uv;
flat out vec4 bulb;
flat out float focus;
float random(float i){return fract(52.982*fract(.06711*i+.00584*i*i));}
void main(){
  uv=vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.;
  int j=gl_InstanceID;
  if(j==0){
    screen=uv;
    bulb=vec4(0.);
    focus=-1.;
  }else{
    float i=float(j),t=cue[0].y;
    float u=random(i+12.),v=random(i+49.),w=random(i+105.);
    bool mainArc=j<=23;
    float a=mainArc?(i-12.)*.19+(u-.5)*.097:(v-.5)*4.74;
    float band=mainArc?.98+.15*(w-.5):.74+.56*w;
    vec2 p=vec2(.67*sin(a),-.748*cos(a))*band;
    float twinkle=.65+.35*cos(6.283*u+t*(3.+floor(6.*v)));
    float size=mainArc?.023+.025*v:.004+.032*u*u;
    float power=mainArc?.97:.19+.43*v;
    int tint=1+int(mod(i*2.+floor(5.*w),5.));
    if(cue[0].x==1.){
      p+=.012*vec2(cos(t+7.*v),sin(t*2.+7.*w));
      // Scatter softer reflections around a deliberately spaced colour run.
      const int garland[23]=int[23](1,5,3,4,1,2,4,2,1,4,5,3,2,5,3,4,1,5,2,1,5,4,3);
      if(mainArc)tint=garland[j-1];
      if(j%7==0)size*=.37;
    }else if(cue[0].x==2.){
      p+=.023*vec2(cos(t+7.*v),sin(t+7.*w));
      size*=.64;
      power*=.71;
      tint=p.x<0.?(p.y<0.?2:1):(p.y<0.?4:5);
    }else if(cue[0].x==4.){
      p=vec2((j%2==0?-1.:1.)*(.50+.22*u),-.65+1.21*v+.009*sin(t*2.+i));
      size*=.51;
      power*=.48;
      tint=p.x<0.?(p.y<0.?2:1):(p.y<0.?4:5);
    }else if(cue[0].x==5.){
      float angle=i*2.4+.05*sin(t+6.*w);
      p=vec2(cos(angle),sin(angle))*(.46+.41*u)+vec2(0.,-.14+.032*cos(t+8.*u));
      size=mainArc?.027+.043*w:.006+.014*v;
      power=mainArc?.46:.88;
    }else if(cue[0].x==6.){
      float life=fract(v+(2.+floor(w*3.))*t*.159154943);
      p=vec2((j%2==0?-1.:1.)*(.28+.56*u)+.049*sin(8.*w+life*6.),.89-1.76*life);
      size=.005+.028*w*w*w;
      power=1.75*sin(3.14159*life);
    }else{
      float age=fract((mainArc?(i+.5*u)/23.:v)+t*.159154943);
      p.y=.62-1.6*age;
      p.x=(j%2==0?-1.:1.)*(.42+.34*w)+.064*sin(t*2.+9.*w);
      size*=.32+.49*u*u;
      power*=1.3*smoothstep(.0,.13,age)*(1.-smoothstep(.82,1.,age));
    }
    focus=(j%7==0)?1.:mainArc?.12+.49*w:.72*u;
    screen=p+uv*size*4.;
    float intensity=mainArc&&cue[0].x==1.?.55+.59*twinkle:.32+.75*twinkle;
    bulb=vec4(cue[tint].rgb,power*cue[tint].w*intensity);
  }
  gl_Position=vec4(screen.x*viewScale.x+viewScale.z,-screen.y*viewScale.y+viewScale.w,.999,1.);
}`

export const backdropFragment = `#version 300 es
precision highp float;
${lamps}
in vec2 screen,uv;
flat in vec4 bulb;
flat in float focus;
out vec4 color;
void main(){
  float feather=1.-smoothstep(.74,.91,max(abs(screen.x),abs(screen.y)));
  float dist=length(screen*vec2(1.,.92));
  if(focus<0.){
    float y=smoothstep(-.59,.4,screen.y);
    vec3 tint=mix(mix(lamp(2),lamp(1),y),mix(lamp(4),lamp(5),y),smoothstep(-.23,.23,screen.x));
    tint=mix(tint,lamp(3),smoothstep(.3,.72,-screen.y-abs(screen.x)*.59));
    float fog=1.-smoothstep(.41,.91,dist);
    float band=exp(-35.*(dist-.54)*(dist-.54));
    color=vec4(.09+.66*tint,.25*fog+.10*band);
    if(cue[0].x==5.){
      vec2 p=screen+vec2(0.,.21);
      float a=atan(p.y,p.x),r=length(p),t=cue[0].y;
      float rays=pow(.5+.5*cos(21.*a+sin(8.*a+t)+t),5.);
      rays+=.68*pow(.5+.5*cos(37.*a-2.*t),9.);
      float crown=exp(-23.*abs(r-.584))+.47*exp(-8.*abs(r-.58));
      color=vec4(mix(vec3(1.,.61,.19),vec3(1.,.95,.72),.56*crown+.22*rays),
                 (.41+.32*rays+.19*crown)*(1.-smoothstep(.39,.99,r))+.11*crown);
    }else if(cue[0].x==6.){
      float heat=1.-smoothstep(.3,.94,dist);
      float fire=.5+.5*sin(screen.x*28.+sin(9.*screen.y+2.*cue[0].y));
      float licks=smoothstep(.1,.87,screen.y+.17*fire);
      color=vec4(mix(vec3(.89,.012,.058),vec3(1.,.38,.025),licks+.14*fire),
                 heat*(.53+.29*licks+.11*fire));
    }else if(cue[0].x==2.){
      float a=atan(screen.y,screen.x);
      float d=abs(dist-.636);
      float sweep=.5+.5*cos(2.*a-2.*cue[0].y);
      float arc=smoothstep(.22,.9,sweep);
      float ring=(.32+.68*arc)*exp(-290.*d);
      float ticks=smoothstep(.42,.52,cos(85.*a))*smoothstep(.32,.55,sweep);
      ring+=ticks*.48*(1.-smoothstep(.002,.007,abs(dist-.663)));
      ring+=.38*exp(-39.*d);
      color+=vec4(tint*.43+.1,.48)*ring;
    }
  }else{
    float r=length(uv)*4.;
    float disk=1.-smoothstep(.57-focus*.3,1.32+focus*.28,r);
    float bloom=exp(-.34*r*r)*(1.-smoothstep(3.,4.,r));
    float edge=exp(-19.*(r-.86)*(r-.86));
    float glint=focus>.9?exp(-23.*abs(uv.x*uv.y)*16.)*bloom:0.;
    float core=exp(-r*r*2.)*(.17+.71*focus)+glint;
    color=vec4(bulb.rgb+core,bulb.a*(.56*disk+.24*bloom+.18*edge+core));
  }
  color.a*=feather*(1.-smoothstep(.78,.926,dist));
}`
