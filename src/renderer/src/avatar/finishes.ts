// Shared house knit (id 15) and twill (id 24) stripe mask; interpolate before void main().
export const housePattern = `float houseInk(float phase,float mode,bool tie){
  float aa=clamp(.6*fwidth(phase),.009,.085);
  float t=fract(phase);
  float x=abs(t-.5);
  float d=x-.11;
  if(mode<1.5){
    if(tie)d=min(d,abs(t-.69)-.024);
  }else if(mode<2.5){
    d=abs(x-.11)-.046;
  }else if(mode<3.5){
    d=min(x-.082,abs(t-.68)-.028);
  }else{
    d=max(x-.166,.031-x);
  }
  return 1.-smoothstep(-aa,aa,d);
}
`

// Accessory branches of the shared GLES / WebGL fragment shader.
// Cloth coordinates count stitches, twill ribs, or leather grain cells.
// Metal and glass reflect the same two rectangular studio lights.
export const finishes = `  }else if(id==5){
    vec3 r=reflect(-V,n);
    float edge=pow(sat(1.-abs(n.z)),2.2);
    float pane=abs(st.x+.49*st.y+.64*r.x+.49);
    float window=(1.-smoothstep(.045,.14,pane))+.47*(1.-smoothstep(.01,.044,abs(pane-.18)));
    window*=1.-smoothstep(-.51,.63,st.y);
    bool custom=D.w>0.;
    bool visor=!custom&&M.r<.07&&M.g>.21,dark=!custom&&M.b<.24;
    float lensR=custom&&D.z>.5?length(vec2((abs(st.x)-.49)*2.,st.y)):length(st);
    float bevel=smoothstep(.85,.985,length(st));
    float glint=.52*window+.48*shine(n,K,72.)+.34*shine(n,F,66.);
    if(custom)glint*=.20+.80*smoothstep(.42,.85,lensR);
    c*=.83+.3*st.y;
    if(visor)c+=vec3(.01,.19,.21)*(.5+.5*cos(st.y*112.));
    c+=vec3(.76,.92,1.)*(glint+.55*edge)+vec3(.23,.39,.41)*bevel;
    float baseAlpha=custom?D.w:(dark?.915:visor?.23:.067);
    alpha=sat(baseAlpha+.74*edge+.63*glint+.17*bevel);
  }else if(id==25||id==26){
    float fresnel=pow(1.-abs(n.z),4.);
    vec3 r=reflect(-V,n);
    if(id==26){
      c*=.62+.34*abs(n.y)+.29*abs(n.x);
      c+=vec3(.22,.27,.3)*fresnel;
      alpha=.43+.46*fresnel;
    }else{
      // Marks are etched in prism coordinates, so the sight follows the
      // optical plane at oblique angles and stays clear of the pupil.
      vec2 p=st+vec2(17.,0.);
      float radius=length(p),arc=min(abs(p.x),abs(p.y));
      float ring=abs(radius-12.)+.85*max(0.,3.-arc);
      float ticks=max(arc,abs(radius-14.)-3.3);
      float sight=min(min(ring,ticks),radius*.69);
      float bars=max(abs(st.y+13.)-1.,abs(st.x-24.)-11.);
      bars=min(bars,max(abs(st.y+8.)-.7,abs(st.x-29.)-6.));
      float ink=1.-smoothstep(.45,1.6,min(sight,bars));
      float warm=1.-smoothstep(.45,1.4,max(abs(st.x-29.)-5.,abs(st.y-14.)-.9));
      float glare=abs(st.x+.55*st.y+28.+22.*r.x);
      float window=.41*(1.-smoothstep(1.,5.,glare))+.29*(1.-smoothstep(.1,1.,abs(glare-8.)));
      c=vec3(.016,.56,.69)+vec3(.7,.95,1.)*(window+fresnel)+.2*exp(-.35*sight);
      c=mix(c,vec3(.61,1.,1.),ink);
      c=mix(c,vec3(1.,.67,.16),warm);
      alpha=sat(.17+.55*fresnel+.53*window+.78*(ink+warm)+.16*exp(-.65*sight));
    }
  }else if(id==6||id==7||id==27||(id>=12&&id<=24)){
    if(n.z<0.)n=-n;
    float grain=noise(st*3.1),sheen=.04,gloss=24.,fuzz=.04;
    if(id==15||id==24){
      bool tie=id==24;
      float phase=tie?st.y-.34*st.x:st.x/15.;
      c=mix(M.rgb,D.rgb,houseInk(phase,D.w,tie));
    }
    if(id==6||id==14||id==15){
      // Slanted yarn pairs, the two halves of a stockinette stitch.
      float x=fract(st.x)-.5;
      float twist=6.283185*(st.y-.85*abs(x));
      float rib=cos(12.56637*x+.39*sin(twist));
      float yarn=.51*rib+.37*cos(twist)+.36*(grain-.5);
      n=normalize(n+vec3(-.19*sin(12.56637*x),.13*sin(twist),0.));
      if(id==14){
        float stripe=fract(st.x/13.);
        c=stripe<.42?vec3(.83,.064,.15):stripe<.54||stripe>.88?vec3(1.,.93,.8):vec3(.025,.39,.375);
      }
      c*=.93+.23*yarn+.15*(grain-.5);
      fuzz=.14;
    }else if(id==12){
      float fleece=.62*noise(st*1.36)+.38*grain;
      c*=.75+.45*fleece;
      n=normalize(n+.64*vec3(fleece-.5,grain-.5,0.));
      fuzz=.23;
    }else if(id==13){
      float fleck=hash(floor(st*vec2(92.,57.)));
      c*=.77+.36*fleck;
      c+=vec3(1.,.9,.69)*(.92*smoothstep(.914,.994,fleck));
      sheen=.78;gloss=37.;
    }else if(id==16){
      float pits=noise(st*1.4+grain),wear=noise(st*.21+pits*.31);
      c*=.71+.31*wear+.21*pits+.14*(grain-.5);
      n=normalize(n+vec3(.23*(pits-.5),.19*(grain-.5),0.));
      sheen=.18;gloss=22.+17.*wear;
    }else if(id==17){
      float pile=noise(st*4.8);
      c*=.88+.16*pile+.09*(grain-.5);
      fuzz=.26;sheen=.095;
    }else if(id==18||id==24||id==19){
      float twill=cos(6.283185*(st.x+st.y)*(id==24?9.:1.));
      c*=.92+.052*twill+.13*grain;
      n=normalize(n+.031*vec3(twill,-twill,0.));
      sheen=id==19?.077:.34;gloss=18.;fuzz=.12;
    }else if(id==21){
      float groove=noise(st*vec2(49.,6.)+noise(st*vec2(18.,3.)));
      c*=.73+.41*groove+.19*st.y;
      n=normalize(n+.24*vec3(groove-.5,grain-.5,0.));
      sheen=.09;
    }else if(id==23){
      sheen=.35;gloss=56.;
    }
    if(id==7||id==27){
      float pits=noise(st*vec2(135.,71.));
      n=normalize(n+.049*vec3(pits-.5,grain-.5,0.));
      c*=.94+.09*pits;
      if(id==27)c*=.82+.29*noise(st*vec2(7.,125.))+.10*grain;
    }
    float key=sat(dot(n,K)),fill=sat(dot(n,F)),rim=sq(1.-abs(n.z));
    vec3 r=reflect(-V,n);
    float panel=1.-smoothstep(.08,.20,abs(r.x-.38*r.y+.51));
    float strip=1.-smoothstep(.06,.16,abs(r.y+.24*r.x+.60));
    if(id==7||id==27){
      float ground=smoothstep(.01,.14,r.y);
      c*=.54+.36*key+.15*fill-.24*ground+.62*panel+.54*strip+.31*rim;
      c+=vec3(1.,.96,.87)*(.25*strip+.25*panel+.92*shine(n,K,55.)+.73*shine(n,F,68.));
      // Schlick reflectance and a roughness-dependent microfacet lobe.
      float rough=.33+.12*grain,h=sat(dot(n,normalize(K+V)));
      float a2=sq(sq(rough)),d=a2/max(.00001,3.14159*sq(sq(h)*(a2-1.)+1.));
      c+=mix(M.rgb,vec3(1.),pow(1.-abs(n.z),5.))*(.17*rim+.034*d*key);
    }else if(id==20){
      c*=.44+.86*key+.6*sq(n.z)+.35*fill;
      c+=.69*strip+.23*panel+.94*shine(n,K,27.)+.25*rim;
    }else if(id==22){
      c+=vec3(.29,.33,.35)*(sq(n.z)+shine(n,K,18.));
    }else{
      c*=.45+.53*key+.23*fill;
      c+=vec3(1.,.94,.84)*sheen*(shine(n,K,gloss)+.53*shine(n,F,gloss*1.5));
      c+=fuzz*rim*(.41+.59*c);
    }
`
