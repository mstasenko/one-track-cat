import { num } from './mesh'
import { projectCoat } from './photo'
import { finishes } from './finishes'
import { bounce } from './illumination'
import type { CatProfile } from './types'

export const shells = 5

export const vertex = `#version 300 es
precision highp float;
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in vec2 uv;
layout(location=3) in vec4 material;
layout(location=4) in vec4 detail;
uniform vec4 frame[5];
out vec3 N,local;
out vec2 st,screen;
out vec4 M,D;
flat out float layer;
uniform int firstLayer;
void main(){
  local=(position-frame[3].xyz)*mat3(frame[0].xyz,frame[1].xyz,frame[2].xyz)/frame[3].w;
  N=normal;st=uv;M=material;D=detail;
  layer=float(firstLayer+gl_InstanceID)/${shells}.0;
  vec3 p=position+layer*(normal*length(detail.xyz)*.57+detail.xyz*(.37+.3*layer));
  screen=(p.xy-512.)/512.;
  p.xy=512.+(p.xy-frame[4].xy)*frame[4].z;
  gl_Position=vec4((p.x-512.)/512.,(512.-p.y)/512.,-p.z/850.,1.);
}`

export const fragment = `#version 300 es
precision highp float;
uniform vec4 frame[5];
in vec3 N,local;
in vec2 st;
in vec4 M,D;
flat in float layer;
uniform sampler2D coat;
out vec4 color;
const vec3 V=vec3(0,0,1),K=vec3(.50,-.64,.58),F=vec3(-.72,-.26,.63);
float hash(vec2 p){
  vec3 q=fract(p.xyx*vec3(.1031,.103,.0973));
  q+=dot(q,q.yzx+33.33);
  return fract((q.x+q.y)*q.z);
}
float noise(vec2 p){
  vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);
}
float sat(float v){return clamp(v,0.,1.);}
float sq(float v){return v*v;}
float shine(vec3 n,vec3 l,float p){return pow(sat(dot(n,normalize(l+V))),p);}
float kk(vec3 t,vec3 l){
  float a=dot(t,l),b=t.z;
  return pow(sat(sqrt(max(0.,(1.-a*a)*(1.-b*b)))-a*b),25.);
}
// Portrait and growth coordinates stay attached to the head even at the nape.
vec3 toHead(vec3 v){return v*mat3(frame[0].xyz,frame[1].xyz,frame[2].xyz);}
float projection(vec3 headNormal){
  return smoothstep(0.38, 0.72, max(0.0, headNormal.z));
}
float portrait(vec3 n,float y){
  // Blending the cheek into the shoulder changes the geometric normal.
  // Fade the photograph by skull azimuth there to keep dye off the nape.
  float cheek=smoothstep(70.,132.,abs(local.x))*smoothstep(382.,468.,y);
  float radial=smoothstep(.22,.84,local.z/max(length(local.xz),1.));
  float head=mix(projection(toHead(n)),radial,cheek)*(1.-smoothstep(521.,557.,y));
  return mix(head,1.,smoothstep(566.,658.,y));
}
float rootMask(){
  return frame[4].w*smoothstep(238.,284.,st.y);
}
float tufts(vec3 p,vec3 w){
  return dot(w,vec3(noise(p.zy),noise(p.xz),noise(p.xy)));
}
${bounce}
void main(){
  vec3 n=normalize(N+vec3(0,0,.00001));
  int id=int(M.w+.5);
  vec3 c=M.rgb;
  float alpha=1.;
  if(id==0||id==28){
    bool ear=id==28;
    float body=ear?0.:smoothstep(514.,627.,st.y);
    id=0;
    vec3 headNormal=toHead(n);
    float photo=portrait(n,st.y)*(ear?rootMask():1.);
    vec3 groom=length(D.xyz)>0.?D.xyz/(length(D.xyz)+.001):vec3(0.,-1.,0.);
    vec2 strand=normalize(groom.xy+vec2(.0001,0));
    float seed=0.,grain=0.,fiber=0.;
    if(body<1.){
      vec3 w=headNormal*headNormal;w*=w;w/=dot(w,vec3(1.));
      vec3 p=vec3(local.x,local.y-.0018*local.z*local.z,local.z*.51);
      seed=tufts(p*.102,w);
      grain=tufts(p*.79+seed*.65,w);
      fiber=hash(floor(local.xy*1.47)+floor(local.z*1.47)*vec2(11.,31.));
    }
    if(body>0.){
      float root=noise(st*.089);
      seed=mix(seed,root,body);
      grain=mix(grain,noise(st*.72+root*.6),body);
      fiber=mix(fiber,hash(floor(st*1.47)),body);
    }
    if(layer>0.){
      float density=.88-layer*.61+.22*(grain-.5);
      if(fiber>density||length(D.xyz)<.5||n.z<-.1)discard;
      alpha=(.22+.25*(1.-layer))*(.62+.38*grain);
    }
    vec4 dye=texture(coat,st/1024.);
    vec3 sampleColor=dye.rgb;
    float lum=dot(sampleColor,vec3(.26,.62,.12));
    float mark=smoothstep(.19,.63,lum)*smoothstep(560.,618.,st.y);
    float velvet=ear?max(1.-smoothstep(.1,2.,length(D.xyz)),frame[4].w*smoothstep(1.03,1.19,D.w))*(1.-rootMask()):0.;
    seed=mix(seed,.5,velvet*.92);
    grain=mix(grain,.5,velvet*.83);
    fiber=mix(fiber,.5,velvet);
    float clump=((seed-.5)*.24+(grain-.5)*.29+(fiber-.5)*.065)*(1.-velvet*.87);
    n=normalize(n+clump*vec3(-strand.y,strand.x,.1));
    vec3 t=normalize(groom-n*dot(groom,n)+.08*n);
    float key=sat(dot(n,K)),fill=sat(dot(n,F)),rim=pow(1.-abs(n.z),2.7);
    float spec=.54*kk(t,K)*key+.39*kk(t,F)*fill;
    float silver=pow(sat(dot(n,normalize(vec3(.78,-.53,-.22)))),3.)+.55*pow(sat(dot(n,vec3(-.85,-.43,-.3))),4.);
    vec3 pigment=max(vec3(.009),c-.073);
    vec3 albedo=max(vec3(.012),sampleColor*.88+pigment*mix(.78,.028,mark));
    albedo=mix(albedo,albedo*clamp(c*1.59,.085,1.12),mark);
    albedo=mix(sampleColor*1.18,albedo,dye.a);
    vec3 base=c*(.99+.38*(seed-.5)+.35*(grain-.5));
    albedo=mix(base,albedo,photo);
    c=albedo*(.59+.41*key+.18*fill)*mix(min(1.14,D.w),D.w,dye.a);
    float ruff=smoothstep(465.,542.,st.y)*(1.-smoothstep(610.,674.,st.y));
    ruff+=rootMask()*smoothstep(41.,124.,abs(local.x))*(1.-smoothstep(304.,332.,st.y));
    c+=vec3(.86,.89,1.)*(.055*spec+.041*shine(n,K,13.)+.017*fill)*(1.-.68*ruff);
    c+=vec3(.97,.87,.8)*silver*(.047+.09*rim)+vec3(.067,.079,.105)*rim;
    c*=.91+.22*grain+.11*(fiber-.5)+.12*layer;
  }else if(id==2){
    vec3 ray=refract(-V,n,1./1.376);
    vec2 p=st-D.xy+ray.xy*.19;
    float r=length(p),a=atan(p.y,p.x),b=noise(vec2(67.*a,r*8.));
    float spokes=noise(vec2(124.*a+2.*b,3.*r));
    float side=smoothstep(.63,.99,abs(frame[2].x));
    vec3 axis=vec3(.44*sign(local.x),0.,.898);
    vec3 origin=vec3(82.*sign(local.x),-27.,152.);
    vec3 dir=toHead(ray);
    vec3 hit=local-origin;
    hit+=dir*max(0.,dot(hit,axis))/max(.12,-dot(dir,axis));
    vec2 iris=vec2(dot(hit,vec3(axis.z,0.,-axis.x)),hit.y)/vec2(35.,30.);
    iris-=D.xy+vec2(.31*frame[2].x,0.);
    float pupil=length(mix(p,iris,side)/vec2(.39-.175*side,.665-.09*side))/D.z;
    float limbus=1.-smoothstep(.82,1.05,length(st*vec2(.97,.97)));
    c=c*(.745+.246*spokes+.115*b)+vec3(.085,.064,.019)*(1.-r);
    c+=vec3(.14,.13,.102)*smoothstep(-.41,.89,p.y);
    c=mix(vec3(.05,.063,.052),c,limbus);
    c=mix(vec3(.009,.026,.04),c,smoothstep(.96,1.035,pupil));
    c*=.49+.51*smoothstep(0.,.57,D.w);
    c+=vec3(.13,.185,.25)*pow(sat(1.-length(st+vec2(.02,.58))),2.);
    vec2 g=st-vec2(.23,-.36)-.23*D.xy;
    c+=vec3(.78,.86,.96)*(1.-smoothstep(.085,.166,length(g*vec2(1.,.86))))+
       vec3(.5,.65,.72)*(1.-smoothstep(.025,.07,length(g+vec2(.24,.12))));
    c+=vec3(.069,.105,.13)*pow(sat(1.-abs(n.z)),1.8);
    c+=vec3(.24,.31,.39)*shine(n,F,52.)+.22*shine(n,K,36.);
    float edge=pow(1.-sat(n.z),2.);
    float sky=smoothstep(-.08,.72,-n.y);
    c=mix(c,vec3(.55,.71,.76)+.18*sky,side*(.08+.52*edge+.14*sky));
    c+=side*(vec3(.38,.46,.51)*shine(n,vec3(.89,-.4,-.28),55.)
        +vec3(.24,.32,.35)*exp(-sq((n.y+.32)*12.))*edge);
  }else if(id==3){
    c=mix(vec3(.019,.012,.021),vec3(.143,.074,.092),smoothstep(.43,1.,st.y)*sat(1.-st.x*st.x));
  }else if(id==10){
    float light=(.42+.54*sat(dot(n,K)))*(1.-.6*st.y)*sat(1.-st.x*st.x);
    c*=light*(.87+.18*noise(st*56.));
    c+=.043*shine(n,K,29.);
  }else if(id==11){
    float bead=noise(st*vec2(6.,94.));
    c*=.56+.44*sat(dot(n,K));
    c+=(.08+.14*bead)*(shine(n,K,37.)+.51*shine(n,F,45.));
  }else if(id==12){
    vec3 enamel=mix(vec3(.74,.52,.52),c,smoothstep(.0,.28,st.y));
    float k=sat(dot(n,K)),f=sat(dot(n,F)),rim=sq(1.-abs(n.z));
    c=enamel*(.52+.42*k+.22*f)+vec3(1.,.98,.94)*(.34*shine(n,K,48.)+.16*shine(n,F,56.))+rim*.06;
  }else if(id==4){
    alpha=.38*pow(1.-st.y,.64);
  }else if(id==8){
    vec3 root=textureLod(coat,st/1024.,0.).rgb;
    float weight=portrait(n,st.y)*(D.w>27.?rootMask():1.);
    c=mix(D.rgb,root*.88+vec3(.025,.028,.034),weight)*(.64+.72*M.x)*M.z;
    c+=vec3(.16,.16,.18)*smoothstep(.88,1.,M.x)*(.8-.45*n.z);
    alpha=(.65-.34*abs(n.z))*(1.-.8*M.y);
  }else if(id>=30){
    if(n.z<0.)n=-n;
    float edge=sq(1.-abs(n.z));
    float grain=hash(floor(st*2.));
    if(id==33){
      float weave=cos(st.x*2.1)*sin(st.y*1.94);
      c*=.82+.13*weave+.17*grain;
      c+=vec3(.02,.03,.054)*smoothstep(150.,190.,abs(st.y));
      vec2 p=st-D.xy;
      float mouse=length((p-vec2(4.,12.))*vec2(.012,.0085));
      vec2 kb=st-vec2(165.,23.);
      kb=abs(mat2(.995,.10,-.10,.995)*kb)-vec2(281.,106.);
      float keyDist=length(max(kb,vec2(0.)));
      c*=.41+.59*smoothstep(.72,1.19,mouse)*smoothstep(0.,19.,keyDist);
      c+=vec3(.022,.09,.138)*(1.-smoothstep(.8,1.18,mouse));
      c+=vec3(.065,.046,.16)*(1.-smoothstep(0.,20.,keyDist));
    }else if(id==34||id==35){
      c*=.29+.71*step(.36,fract(st.y*(id==34?75.:25.)));
    }else if(id==36){
      float mask=smoothstep(.0,.5,st.y);
      c=(c*(.51+.54*mask)+vec3(.23,.34,.55)*shine(n,K,28.))
         *(.66+.34*smoothstep(0.,.16,st.x))+.025*grain;
      c+=vec3(.04,.11,.13)*smoothstep(.89,1.,st.x);
    }else if(id!=32){
      float spec=shine(n,K,44.)+.7*shine(n,F,61.);
      c=c*(.66+.51*sat(dot(n,K))+.23*sat(dot(n,F))+.085*grain)
        +vec3(.72,.86,1.)*(spec*(id==31?.68:.17)+edge*.13);
    }
${finishes}
  }else{
    float k=sat(dot(n,K)),f=sat(dot(n,F)),rim=sq(1.-abs(n.z));
    float spec=shine(n,K,22.)+.5*shine(n,F,35.);
    c=c*(.45+.48*k+.23*f)+vec3(1,.94,.84)*spec*(id==9?.16:.079)+rim*.1;
    if(id==9)c*=.85+.26*noise(st*52.);
  }
  if(cue[0].x>0.)c=illuminate(c,n,id,alpha);
  color=vec4(c,alpha);
}`

// Neutralize backdrop spill, reflections in the old sockets, and deep blue
// edge pixels before generating mipmaps. Only the coat uses this material.
export function atlas({ data }: { data: Uint8ClampedArray | Uint8Array }, cat: CatProfile): Uint8Array {
  const a = new Uint8Array(data)
  for (let y = 0; y < 1024; y += 1) {
    for (let x = 0; x < 1024; x += 1) {
      const i = (y * 1024 + x) * 4
      const r = num(a, i)
      const g = num(a, i + 1)
      const b = num(a, i + 2)
      if (b > g + 20 && b > r + 30) {
        const l = Math.min(44, Math.max(14, r + 5))
        a[i] = l
        a[i + 1] = l
        a[i + 2] = l + 3
      }
      if (cat.chest.coverage < 0.006 && x > 456 && x < 642 && y > 571 && y < 781) {
        const j = (y * 1024 + x - 132) * 4
        for (let k = 0; k < 3; k += 1) a[i + k] = num(data, j + k)
      }
      const t = Math.abs(x - 515) - 82
      if (y > 319 && y < 408 && Math.hypot(t / 37, (y - 365 + t * 0.135) / 31) < 1.04) {
        const j = 4 * ((y < 365 ? y - 49 : y + 51) * 1024 + x)
        for (let k = 0; k < 3; k += 1) a[i + k] = Math.min(62, num(data, j + k) * 0.82)
      }
    }
  }
  return projectCoat(a, cat)
}
