import { projectCoat } from './photo'
import { finishes, clubPattern } from './finishes'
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
uniform vec4 viewScale;
uniform vec4 impact;
out vec3 N,local,world;
out vec2 st,screen;
out float contact;
out vec4 M,D;
flat out float layer;
uniform int firstLayer;
uniform vec4 occluders[12];
const vec3 K=vec3(.50,-.64,.58);
// Contact shade: the soft key shadow of up to six proxy capsules (head, forearms, worn items), per vertex because
// the penumbra (24 to 40 units) is wider than the mesh spacing. The penumbra widens with the distance travelled
// toward the key. Surfaces turning away from the key keep their own terminator, so a proxy never shades the part
// it stands for. At most 45 % dark; strength in occluders[2i+1].w.
float keyShadow(vec3 p,vec3 n){
  float v=1.,o=0.;
  for(int i=0;i<12;i+=2){
    vec4 a=occluders[i],b=occluders[i+1];
    if(a.w<=0.)break;
    vec3 ba=b.xyz-a.xyz,pa=p-a.xyz,u=pa-dot(pa,K)*K,w=ba-dot(ba,K)*K;
    float s=clamp(dot(u,w)/max(dot(w,w),.001),0.,1.);
    float t=s*dot(ba,K)-dot(pa,K),pen=.12*a.w+.25*max(t,0.);
    v=min(v,1.-b.w*smoothstep(0.,.3*a.w,t)*(1.-smoothstep(a.w-pen,a.w+pen,length(u-s*w))));
    // Plus the ambient part: how much of the sky above the surface the capsule fills.
    vec3 d=a.xyz+ba*clamp(dot(pa,ba)/max(dot(ba,ba),.001),0.,1.)-p;
    float l=max(length(d),a.w);
    o=max(o,b.w*clamp(dot(n,d/l)+.2,0.,1.)/1.2*a.w*a.w/(l*l));
  }
  return 1.-.45*max((1.-v)*smoothstep(-.05,.45,dot(n,K)),o);
}
void main(){
  local=(position-frame[3].xyz)*mat3(frame[0].xyz,frame[1].xyz,frame[2].xyz)/frame[3].w;
  N=normal;st=uv;M=material;D=detail;
  layer=float(firstLayer+gl_InstanceID)/${shells}.0;
  float loft=max(0.,frame[0].w);
  vec3 p=position+layer*(normal*length(detail.xyz)*(.57+.24*loft)+detail.xyz*(.37+.3*layer));
  contact=keyShadow(p,normal);
  if(impact.x!=0.){
    float w=1.-smoothstep(475.,620.,p.y);
    float sy=max(.25,1.+impact.x*w);
    float sx=inversesqrt(sy);
    p=frame[3].xyz+(p-frame[3].xyz)*vec3(sx,sy,sx);
    N=normalize(normal/vec3(sx,sy,sx));
  }
  world=p;
  screen=(p.xy-512.)/512.;
  p.xy=512.+(p.xy-frame[4].xy)*frame[4].z;
  gl_Position=vec4(((p.x-512.)/512.)*viewScale.x+viewScale.z,((512.-p.y)/512.)*viewScale.y+viewScale.w,-p.z/850.,1.);
}`

export const fragment = `#version 300 es
precision highp float;
uniform vec4 frame[5];
in vec3 N,local;
in vec2 st;
in float contact;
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
// Studio light: a wrapped key keeps the terminator soft, the low ambient keeps the form (key to fill about 3:1),
// and a cool rim on the fill side separates dark coats and items from dark footage.
float wrapKey(vec3 n){return sat((dot(n,K)+.3)/1.3);}
vec3 coolRim(vec3 n){return vec3(.11,.14,.2)*sq(1.-abs(n.z))*sat(dot(normalize(n.xy+vec2(.00001,0)),normalize(F.xy)));}
// Soft shoulder above .8 instead of clipping, then +-0.5 LSB dither against banding in 8-bit gradients.
vec3 tone(vec3 c){
  vec3 t=vec3(.8);
  c=mix(c,t+.2*(1.-exp((t-c)/.2)),step(t,c));
  return c+(hash(gl_FragCoord.xy)-.5)/255.;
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
// The studio has no lamp clock. Carry phase and plume offset in D instead.
vec4 lightVeil(){
  // Normalize after interpolation to keep threads smooth across the
  // diagonals of the tapering strips. D.z is the local half-width.
  float x=st.x/D.z,t=st.y;
  float wave=D.x*4.+D.y-11.*t;
  float pulse=.5+.5*sin(wave+.32*sin(2.*wave));
  float f=sin(D.x*3.-8.*t+D.y);
  float g=sin(D.x*5.-13.*t+2.*D.y);
  // Separate and rejoin the threads, filtering detail below one pixel.
  float a=x-.24*f-.15;
  float b=x+.24*g+.18;
  float aa=clamp(.6*fwidth(x),.012,.035);
  float threads=exp(-sq(a/aa))+.87*exp(-sq(b/aa))+.56*exp(-sq((a-.11*g-.08)/aa));
  float silk=.5+.5*sin(108.*x+8.*f+3.*g+3.*sin(17.*x+wave));
  silk=mix(silk,.5,smoothstep(.019,.035,aa));
  float halo=exp(-6.5*x*x);
  float spine=exp(-sq((12.5-3.8*pulse)*x));
  float ribbons=exp(-sq(13.*a))+.86*exp(-sq(10.*b));
  // A few glints glide along the edge of each stream.
  float drift=7.*t-10.*D.x/6.2831853;
  float h=hash(vec2(mod(floor(drift),10.),round(D.y*10.)));
  vec2 d=vec2(x-sign(h-.5)*(.35+.8*abs(h-.5)),(fract(drift)-.5)*1.35);
  float r2=dot(d,d);
  float glint=(1.2*exp(-1300.*r2)+.37*exp(-117.*r2))*sq(sin(27.*h+wave));
  float heat=sat(1.22*spine+.87*threads+.20*silk*halo+.32*ribbons+glint);
  vec3 gold=mix(vec3(1.,.42,.018),vec3(1.,.79,.22),exp(-18.*x*x));
  vec3 c=mix(gold,M.rgb,heat);
  float alpha=.43*halo+.35*exp(-35.*x*x)+.69*spine+.68*threads+.22*silk*halo+.26*ribbons;
  alpha*=.81+.27*pulse;
  float fade=smoothstep(0.,.075,t)*(1.-smoothstep(.56,1.,abs(x)))*(1.-smoothstep(.71,1.,t));
  return vec4(c,sat(alpha+glint)*fade);
}

${bounce}
${clubPattern}
void main(){
  vec3 n=normalize(N+vec3(0,0,.00001));
  int id=int(M.w+.5);
  vec3 c=M.rgb;
  float alpha=1.;
  // Unlit translucent volumes. Keep the scanner hue independent of the scene lights.
  if(id==29){
    if(D.w>0.){color=lightVeil();return;}
    float x=abs(st.x);
    float core=exp(-5.*x*x);
    float beam=(.39+.28*core+.24*exp(-110.*sq(x-.76)))*(1.-smoothstep(.76,1.,x));
    float fade=pow(max(0.,1.-st.y),1.42)*(.94+.06*cos(st.y*22.));
    color=vec4(c,D.x>0. ? .30*pow(abs(n.z),4.) : beam*fade);
    return;
  }
  if(id==0||id==28){
    bool ear=id==28;
    float plush=max(0.,frame[0].w),skin=max(0.,-frame[0].w);
    float shag=frame[1].w,sheen=frame[2].w;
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
      // Break the long coat into larger overlapping locks in head space.
      vec3 locks=p-vec3(.31*sign(p.x)*p.y,.46*p.y,0.)*shag;
      seed=tufts(locks*.102,w);
      // Grain and fibre cells are at least one output pixel (2 units at 512 px) so the shells do not crawl.
      grain=tufts(p*.4+seed*.65,w);
      fiber=hash(floor(local.xy*.5)+floor(local.z*.5)*vec2(11.,31.));
    }
    if(body>0.){
      float root=noise(st*.089);
      seed=mix(seed,root,body);
      grain=mix(grain,noise(st*.36+root*.6),body);
      fiber=mix(fiber,hash(floor(st*.5)),body);
    }
    if(layer>0.){
      float density=.86-layer*.64+.18*plush+.22*(grain-.5)+shag*.32*(seed-.5);
      if(fiber>density||length(D.xyz)<.5||n.z<-.1)discard;
      alpha=(.22+.25*(1.-layer)+.05*plush)*(.62+.38*grain);
    }
    vec4 dye=texture(coat,st/1024.);
    vec3 sampleColor=dye.rgb;
    float lum=dot(sampleColor,vec3(.26,.62,.12));
    float mark=smoothstep(.19,.63,lum)*smoothstep(560.,618.,st.y);
    float velvet=ear?max(1.-smoothstep(.1,2.,length(D.xyz)),frame[4].w*smoothstep(1.03,1.19,D.w))*(1.-rootMask()):0.;
    velvet=max(velvet,1.-smoothstep(.01,.5,length(D.xyz)));
    seed=mix(seed,.5,velvet*.92);
    grain=mix(grain,.5,velvet*.83);
    fiber=mix(fiber,.5,velvet);
    float clump=((seed-.5)*(.24+.28*shag)+(grain-.5)*(.29-.12*plush)+(fiber-.5)*.065)*(1.-velvet*.87);
    clump*=1.-.45*sheen;
    n=normalize(n+clump*vec3(-strand.y,strand.x,.1));
    vec3 t=normalize(groom-n*dot(groom,n)+.08*n);
    float key=sat(dot(n,K)),fill=sat(dot(n,F)),rim=pow(1.-abs(n.z),2.7);
    float spec=.54*kk(t,K)*key+.39*kk(t,F)*fill;
    float silver=pow(sat(dot(n,normalize(vec3(.78,-.53,-.22)))),3.)+.55*pow(sat(dot(n,vec3(-.85,-.43,-.3))),4.);
    vec3 pigment=max(vec3(.009),c-.073);
    vec3 albedo=max(vec3(.012),sampleColor*.88+pigment*mix(.78,.028,mark));
    albedo=mix(albedo,albedo*clamp(c*1.59,.085,1.12),mark);
    // Protect highlights in cream and silver coats under the studio key.
    albedo=mix(sampleColor*mix(1.14,.98,smoothstep(.36,.83,lum)),albedo,dye.a);
    vec3 base=c*(.99+.38*(seed-.5)+.35*(grain-.5));
    albedo=mix(base,albedo,photo);
    c=albedo*(.34+.62*wrapKey(n)+.16*fill)*mix(min(1.14,D.w),D.w,dye.a)+coolRim(n);
    float ruff=smoothstep(465.,542.,st.y)*(1.-smoothstep(610.,674.,st.y));
    ruff+=rootMask()*smoothstep(41.,124.,abs(local.x))*(1.-smoothstep(304.,332.,st.y));
    float gloss=(.031+.062*sheen)*spec+.041*shine(n,K,13.);
    gloss=mix(gloss,.046*shine(n,K,8.)+.019*shine(n,F,12.),skin);
    c+=vec3(.86,.89,1.)*(gloss+.017*fill)*(1.-.68*ruff);
    c+=vec3(.97,.87,.8)*silver*(.047+.09*rim)+vec3(.067,.079,.105)*rim;
    float grainGain=1.-.36*plush-.24*sheen;
    // Dark roots between the locks, lighter thinning tips.
    c*=.96+(.22*(grain-.5)+.11*(fiber-.5))*grainGain+.24*layer+.13*shag*(seed-.5)-.08*(1.-layer)*(1.-seed);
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
    // Catchlights: the key window (rounded, with a mullion) and the fill reflected by a spherical cornea in the
    // export frame, so both eyes show the light where it is; the cornea follows the gaze (which carries head yaw and
    // pitch). The upper lid wipes them and a wet line lights the lower lid.
    vec3 cn=normalize(mat3(frame[0].xyz,frame[1].xyz,frame[2].xyz)*vec3((st-.4*D.xy)*.8,1.));
    vec2 kp=cn.xy-normalize(K+V).xy,kq=abs(kp)-vec2(.085,.065);
    float kd=length(max(kq,0.))+min(max(kq.x,kq.y),0.)-.05,ka=fwidth(kd)+.001;
    float win=(1.-smoothstep(-ka,ka,kd))*(1.-.45*(1.-smoothstep(0.,.012,min(abs(kp.x),abs(kp.y)))));
    float fillLight=1.-smoothstep(.03,.07,length(cn.xy-normalize(F+V).xy));
    c+=(vec3(.85,.9,.97)*win+vec3(.4,.5,.58)*fillLight)*smoothstep(.06,.22,D.w);
    c+=vec3(.3,.33,.37)*exp(-sq((D.w-.96)*30.));
    c+=vec3(.069,.105,.13)*pow(sat(1.-abs(n.z)),1.8);
    c+=vec3(.24,.31,.39)*shine(n,F,52.)+.22*shine(n,K,36.);
    float edge=pow(1.-sat(n.z),2.);
    float sky=smoothstep(-.08,.72,-n.y);
    c=mix(c,vec3(.55,.71,.76)+.18*sky,side*(.08+.52*edge+.14*sky));
    c+=side*(vec3(.38,.46,.51)*shine(n,vec3(.89,-.4,-.28),55.)
        +vec3(.24,.32,.35)*exp(-sq((n.y+.32)*12.))*edge);
  }else if(id==3){
    c=mix(vec3(.019,.012,.021),vec3(.143,.074,.092),smoothstep(.43,1.,st.y)*sat(1.-st.x*st.x));
    float gum=exp(-sq((st.y-.064)*14.))+.72*exp(-sq((st.y-.93)*14.));
    c+=vec3(.21,.083,.088)*gum*(1.-.62*st.x*st.x);
  }else if(id==10){
    n=faceforward(n,-V,n);
    float x=abs(st.x),groove=exp(-sq(10.*x)),edge=exp(-sq(9.*(x-.73)));
    float root=smoothstep(.15,.475,st.y);
    vec3 rose=mix(c,vec3(.62,.185,.24),sat(1.14*x*x+.71*root));
    // The nap follows the arch. Filter the papillae as they fall below a pixel.
    vec2 uv=vec2(st.x*43.,st.y*126.+18.*x*x);
    float fine=1.-smoothstep(.48,1.35,max(fwidth(uv.x),fwidth(uv.y)));
    float grain=noise(uv+.62*noise(uv*.63));
    float nap=(grain-.5)*fine;
    float light=.66+.32*sat(dot(n,K))+.12*sat(dot(n,F));
    c=rose*light*(.94+.18*nap-.18*groove)*(1.-.57*root);
    float wet=.18*shine(n,K,34.)+.11*shine(n,F,24.);
    float film=.105*edge+.082*exp(-sq(26.*(st.x+.103)))+.053*exp(-sq(x*2.4));
    float glint=.23*smoothstep(.65,.94,grain)*fine*(.3+.7*edge+.5*groove);
    c+=vec3(1.,.89,.87)*(wet+film*(1.+1.4*nap)+glint)*(1.-root);
  }else if(id==11){
    float bead=noise(st*vec2(6.,94.));
    c*=.56+.44*sat(dot(n,K));
    c+=(.08+.14*bead)*(shine(n,K,37.)+.51*shine(n,F,45.));
  }else if(id==38){
    // Teeth: ahead of the id>=30 branch, which they must not reach.
    vec3 enamel=mix(vec3(.54,.30,.25),c,smoothstep(.04,.41,st.y));
    float k=sat(dot(n,K)),f=sat(dot(n,F)),rim=sq(1.-abs(n.z));
    c=enamel*(.55+.37*k+.19*f)+vec3(1.,.98,.94)*(.20*shine(n,K,37.)+.11*shine(n,F,45.))+rim*.06;
  }else if(id==4){
    // Strands are drawn at least a pixel wide; D.x carries the coverage of their modelled width.
    alpha=.38*pow(1.-st.y,.64)*(D.x>0.?D.x:1.);
  }else if(id==8){
    vec3 root=textureLod(coat,st/1024.,0.).rgb;
    float weight=portrait(n,st.y)*(D.w>27.?rootMask():1.);
    // Guard hairs are a pixel wide with the coverage of their old random width (.31 to .82 of hairRadius); dark at
    // the root, lighter in their own colour toward the thinning tip, never a white scratch.
    c=mix(D.rgb,root*.88+vec3(.025,.028,.034),weight)*(.64+.72*M.x)*M.z;
    c*=.85+.45*M.y;
    alpha=(.65-.34*abs(n.z))*(1.-.8*M.y)*(.25+.41*fract(M.x*13.7));
  }else if(id==37){
    if(n.z<0.)n=-n;
    float shaft=1.-smoothstep(.008,.065,abs(st.x));
    float barb=cos(390.*st.y-33.*abs(st.x));
    float fine=1.-smoothstep(.6,2.,fwidth(st.y)*62.);
    c*=.67+.23*sat(dot(n,K))+.14*sat(dot(n,F))+.022*barb*fine;
    float gilt=smoothstep(.88,.98,st.y+.06*abs(st.x));
    c=mix(c,vec3(.97,.69,.26),gilt*.74);
    c=mix(c,vec3(1.,.78,.38),shaft*(1.-st.y)*.91);
    c+=.095*shine(n,K,19.);
  }else if(id>=30&&id<=36){
    if(n.z<0.)n=-n;
    float edge=sq(1.-abs(n.z));
    float grain=hash(floor(st*2.));
    if(id==33){
      float weave=cos(st.x*2.1)*sin(st.y*1.94);
      c*=.82+.13*weave+.17*grain;
      c+=vec3(.02,.03,.054)*smoothstep(150.,190.,abs(st.y));
      vec2 p=st-D.xy;
      float mouse=length((p-vec2(4.,12.))*vec2(.012,.0085));
      // D.zw: the board's shadow box minus the gaming board's, +512 on w for a board without underglow.
      float unlit=step(256.,D.w);
      vec2 kb=st-vec2(165.,23.);
      kb=abs(mat2(.995,.10,-.10,.995)*kb)-(vec2(281.,106.)+vec2(D.z,D.w-512.*unlit));
      float keyDist=length(max(kb,vec2(0.)));
      c*=.41+.59*smoothstep(.72,1.19,mouse)*smoothstep(0.,19.,keyDist);
      c+=vec3(.022,.09,.138)*(1.-smoothstep(.8,1.18,mouse));
      c+=(1.-unlit)*vec3(.065,.046,.16)*(1.-smoothstep(0.,20.,keyDist));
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
    c=c*(.28+.60*wrapKey(n)+.20*f)+vec3(1,.94,.84)*spec*(id==9?.16:.079)+rim*.1+coolRim(n);
    if(id==9)c*=.85+.26*noise(st*52.);
  }
  if(id!=22&&id!=25&&id!=26)c*=contact;
  if(cue[0].x>0.)c=illuminate(c,n,id,alpha);
  // The studio has no lamps to grade the colour: the light of lit items is only added to it.
  else if(itemLit()){float a=alpha;c+=illuminate(vec3(0.),n,id,a);}
  if((cue[0].z>0.||cue[0].w>0.)&&(id==0||id==8)){
    float rim=sq(1.-abs(n.z));
    float upper=1.-smoothstep(510.,680.,world.y);
    c+=upper*rim*(vec3(.72,.035,.018)*cue[0].z+vec3(.48,.25,.045)*cue[0].w);
  }
  if(id==5&&D.w>0.){
    float mask=D.z>.5?length(vec2((abs(st.x)-.49)*2.,st.y)):length(st);
    alpha=min(alpha,mix(.24,.84,smoothstep(.46,.92,mask)));
    // Glint (lenses.ts): a soft see-through band at offset D.x, strength D.y, slanted as the window streak above.
    float sweep=D.y*(1.-smoothstep(.04,.16,abs(dot(st,vec2(.894,.447))-D.x)));
    c=mix(c,vec3(1.,.97,.9),.8*sweep);
    alpha=max(alpha,.42*sweep);
  }
  color=vec4(tone(c),alpha);
}`

// Build directly into the upload buffer. Never copy the blue backdrop or
// the default cat's eyes into an intermediate photo atlas.
export function atlas({ data }: { data: Uint8ClampedArray | Uint8Array }, cat: CatProfile): Uint8Array {
  return projectCoat(data, cat)
}
