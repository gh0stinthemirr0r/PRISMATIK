// Lazily loaded to keep the price chart, keyboard controls and data independent of GPU startup.
import type { Surface } from "./surface";
import {
  BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Group, LineBasicMaterial,
  LineSegments, Mesh, MeshBasicMaterial, OrthographicCamera, Scene, SphereGeometry,
  TorusKnotGeometry, Vector3, WebGLRenderer, SRGBColorSpace, WireframeGeometry
} from "three";

const clamp=(v:number,lo:number,hi:number)=>Math.min(hi, Math.max(lo, v));
const tau=Math.PI*2;
const point=new Vector3();

export function createMarketScene(host:HTMLDivElement) {
  const scene = new Scene(), group = new Group();
  const camera = new OrthographicCamera(-3,3,1,-1,.1,60);
  camera.position.z=10;
  camera.updateMatrixWorld();
  scene.add(group);
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("webgl2",{alpha:true,antialias:true,powerPreference:"low-power"});
  let renderer:WebGLRenderer|undefined,draw:CanvasRenderingContext2D|null=null,active=canvas;
  if(context){
    try {
      renderer = new WebGLRenderer({canvas,context,alpha:true,antialias:true});
      renderer.setClearColor(0x000000,0);
    } catch { renderer=undefined; }
  }
  if(!renderer){
    active=document.createElement("canvas");
    draw=active.getContext("2d");
  }
  host.appendChild(active);
  const marker = new Mesh(new SphereGeometry(.025,12,8),new MeshBasicMaterial({depthTest:false}));
  marker.renderOrder=5; marker.visible=false;
  group.add(marker);

  let mesh:Mesh<BufferGeometry,MeshBasicMaterial>,grid:LineSegments<BufferGeometry,LineBasicMaterial>,profile:typeof grid,base:typeof grid;
  let w=1,h=1,aspect=1,scale=1,light=false,model:Surface|null=null;
  let positions:number[]=[],lines:number[]=[],colors:number[]=[],projected:number[][]=[],faces:number[]=[];
  let yaw=-.27,tilt=.48,zoom=1,selected=-1,frame=0,disposed=false;
  const reduce=window.matchMedia("(prefers-reduced-motion: reduce)");
  let shown=true;
  const css=(key:string)=>getComputedStyle(host).getPropertyValue("--color-"+key).trim();
  function release(item:typeof mesh|typeof grid){
    if(!item)return;
    group.remove(item);
    item.geometry.dispose();
    item.material.dispose();
  }
  function resize() {
    const width=Math.max(host.clientWidth,1),height=Math.max(host.clientHeight,1);
    if(w===width && h===height)return;
    w=width;h=height;aspect=w/h;
    scale=Math.min(window.devicePixelRatio||1,2);
    if(renderer){renderer.setPixelRatio(scale);renderer.setSize(w,h,false);}
    else {active.width=w*scale;active.height=h*scale;draw?.setTransform(scale,0,0,scale,0,0);}
    if(model)build(model);
    else request();
  }
  function colorBetween(low:Color,mid:Color,high:Color,n:number){
    return n<.5?low.clone().lerp(mid,n*2):mid.clone().lerp(high,n*2-1);
  }
  function build(surface:Surface|null){
    model=surface;
    release(mesh);release(grid);release(base);release(profile);
    positions=[];lines=[];colors=[];faces=[];projected=[];
    light=getComputedStyle(host).colorScheme==="light";
    const accent=new Color(css("chart-accent"));
    const primary=new Color(css("brand-primary"));
    const cyan=new Color(css("chart-secondary"));
    const up=new Color(css("up"));
    const down=new Color(css("down"));
    const bg=new Color(css("surface-1"));
    marker.material.color.set(css("text-primary"));
    const shape = new BufferGeometry();
    if(surface) {
      const {cols,rows,values,min,max,breaks}=surface;
      const stops = new Set(breaks);
      const span=max-min;
      const halfWidth=Math.max(1,aspect*.89);
      const depth=Math.min(.95,halfWidth*.7);
      for(let j=0;j<rows;j++){
        for(let i=0;i<cols;i++){
          const k=j*cols+i;
          const n=span>0?(values[k]-min)/span:.5;
          const x=(2*i/(cols-1)-1)*halfWidth;
          const z=(1-2*j/(rows-1))*depth;
          const y=(n-.5)*1.16;
          positions.push(x,y,z);
          const baseColor=colorBetween(accent,primary,cyan,n);
          if(surface.metric==="Return") {
            if(values[k]<0)baseColor.lerp(down, .68*Math.abs(values[k]/Math.min(-1e-9,min)));
            else baseColor.lerp(up, .62*values[k]/Math.max(1e-9,max));
          }
          colors.push(...baseColor.toArray());
          if(i && !stops.has(i))lines.push(k-1,k);
          if(j && (i%2===0 || i===cols-1))lines.push(k-cols,k);
          if(i && j && !stops.has(i))faces.push(k-cols-1,k-1,k,k-cols-1,k,k-cols);
        }
      }
      shape.setAttribute("position",new Float32BufferAttribute(positions,3));
      shape.setIndex(faces);
      const fillColors=[];
      for(let i=0;i<colors.length;i+=3){
        fillColors.push(...new Color().fromArray(colors,i).lerp(bg,light ? .64:.81).toArray());
      }
      shape.setAttribute("color",new Float32BufferAttribute(fillColors,3));
      mesh=new Mesh(shape, new MeshBasicMaterial({side:DoubleSide,vertexColors:true,polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:1}));
      group.add(mesh);
      const lattice=new BufferGeometry();
      lattice.setAttribute("position",shape.attributes.position);
      lattice.setAttribute("color",new Float32BufferAttribute(colors,3));
      lattice.setIndex(lines);
      grid=new LineSegments(lattice,new LineBasicMaterial({vertexColors:true,transparent:true,opacity:light ? .80:.88}));
      group.add(grid);
      const floor=[];
      for(let t=0;t<=12;t++){
        const x=(t/6-1)*halfWidth;
        floor.push(x,-.64,-depth,x,-.64,depth);
      }
      for(let t=0;t<=6;t++){
        const z=(t/3-1)*depth;
        floor.push(-halfWidth,-.64,z,halfWidth,-.64,z);
      }
      const plane=new BufferGeometry();
      plane.setAttribute("position",new Float32BufferAttribute(floor,3));
      base=new LineSegments(plane,new LineBasicMaterial({color:accent,transparent:true,opacity:.22}));
      group.add(base);
      const strip=new BufferGeometry();
      const segments=[];
      for(let i=1;i<rows;i++)segments.push(i-1,i);
      strip.setIndex(segments);
      strip.setAttribute("position",new Float32BufferAttribute(new Float32Array(rows*3),3));
      profile=new LineSegments(strip,new LineBasicMaterial({color:css("text-primary"),depthTest:false,transparent:true,opacity:.86}));
      profile.renderOrder=4;
      group.add(profile);
      highlight(selected);
    } else {
      // Abstract, unscaled prism sculpture used only where no data is being depicted.
      const knot=new TorusKnotGeometry(.51,.149,138,12,2,3);
      const wire=new WireframeGeometry(knot);
      knot.dispose();shape.dispose();
      positions=Array.from(wire.attributes.position.array);
      for(let i=0;i<positions.length;i+=3) {
        const k=i/3;
        lines.push(k);
        colors.push(...colorBetween(primary,accent,cyan,clamp((positions[i+1]+.8)/1.6,0,1)).toArray());
      }
      wire.setAttribute("color",new Float32BufferAttribute(colors,3));
      grid=new LineSegments(wire,new LineBasicMaterial({vertexColors:true,transparent:true,opacity:.48}));
      group.add(grid);
      marker.visible=false;
    }
    request();
  }
  function highlight(index:number){
    if(!model)return;
    selected=index<positions.length/3?index:-1;
    marker.visible=profile.visible=selected>=0;
    if(selected>=0){
      marker.position.fromArray(positions,selected*3);
      const attr=profile.geometry.attributes.position;
      for(let j=0;j<model.rows;j++){
        const k=3*(j*model.cols+(selected%model.cols));
        attr.setXYZ(j,positions[k],positions[k+1],positions[k+2]);
      }
      attr.needsUpdate=true;
      profile.frustumCulled=false;
    }
    request();
  }
  function prepare(){
    group.updateMatrixWorld();
    projected.length=0;
    for(let i=0;i<positions.length;i+=3){
      point.fromArray(positions,i).applyMatrix4(group.matrixWorld).project(camera);
      projected.push([(point.x+1)*w/2,(1-point.y)*h/2,point.z]);
    }
  }
  function pick(x:number,y:number){
    if(!model || !positions.length)return -1;
    if(!projected.length)prepare();
    let best=24*24,index=-1;
    projected.forEach(([px,py,z],i)=>{
      const d=(px-x)**2+(py-y)**2+z*15;
      if(d<best){best=d;index=i;}
    });
    return index;
  }
  function software(){
    const ctx=draw;
    if(!ctx)return;
    prepare();
    ctx.clearRect(0,0,w,h);
    ctx.lineWidth=.85;
    ctx.lineJoin="round";
    const color=new Color();
    const bg=new Color(css("surface-1"));
    const vertex=(i:number,first=false)=>{const p=projected[i];if(first)ctx.moveTo(p[0],p[1]);else ctx.lineTo(p[0],p[1]);};
    // A software projection of the identical Three.js geometry on non-WebGL WebViews.
    if(model){
      const order=[];
      for(let k=0;k<faces.length;k+=6)order.push(k);
      order.sort((a,b)=>projected[faces[b]][2]-projected[faces[a]][2]);
      for(const f of order){
        const i=faces[f];
        const c=color.fromArray(colors,i*3);
        ctx.beginPath();vertex(i,true);vertex(faces[f+1]);vertex(faces[f+2]);vertex(faces[f+5]);ctx.closePath();
        ctx.strokeStyle=c.getStyle(SRGBColorSpace);
        ctx.fillStyle=c.lerp(bg,light ? .70:.81).getStyle(SRGBColorSpace);
        ctx.fill();ctx.globalAlpha=.68;ctx.stroke();ctx.globalAlpha=1;
      }
      if(selected>=0){
        ctx.strokeStyle=ctx.fillStyle=css("text-primary");ctx.lineWidth=1.5;
        ctx.beginPath();
        for(let j=0;j<model.rows;j++)vertex(j*model.cols+selected%model.cols,j===0);
        ctx.stroke();
        const p=projected[selected];ctx.beginPath();ctx.arc(p[0],p[1],3,0,tau);ctx.fill();
      }
    } else {
      ctx.globalAlpha=.47;
      for(let i=0;i<lines.length;i+=2){
        ctx.strokeStyle=color.fromArray(colors,lines[i]*3).getStyle(SRGBColorSpace);
        ctx.beginPath();vertex(lines[i],true);vertex(lines[i+1]);ctx.stroke();
      }
      ctx.globalAlpha=1;
    }
  }
  let last=0;
  function paint(time:number){
    frame=0;
    if(disposed || !shown || document.hidden)return;
    const reduced=reduce.matches||document.documentElement.dataset.motion==="reduce";
    if(!model && time-last<42 && !reduced){request();return;}
    last=time;
    const angle=reduced?0:time*.00016;
    group.rotation.set(tilt,model?yaw:yaw+angle,model?0:.35,"XYZ");
    let centerX=0,centerY=0;
    let ry=Math.max(1,1/aspect),rx=aspect*ry;
    if(model){
      // Fit the actual rotated observations. Very wide embedded charts have a
      // different aspect ratio from the expanded view; never crop an extreme.
      group.updateMatrixWorld();
      let l=Infinity,r=-Infinity,t=-Infinity,b=Infinity;
      for(let i=0;i<positions.length;i+=3){
        point.fromArray(positions,i).applyMatrix4(group.matrixWorld);
        l=Math.min(l,point.x);r=Math.max(r,point.x);
        t=Math.max(t,point.y);b=Math.min(b,point.y);
      }
      centerX=(l+r)*.5;centerY=(t+b)*.5;
      rx=Math.max(.1,(r-l)*.55/zoom);
      ry=Math.max(.35,(t-b)*.59/zoom);
    }
    camera.left=centerX-rx;camera.right=centerX+rx;
    camera.top=centerY+ry;camera.bottom=centerY-ry;
    camera.updateProjectionMatrix();
    projected.length=0;
    if(renderer)renderer.render(scene,camera);
    else software();
    if(!model&&!reduced)request();
  }
  function request(){if(!frame&&!disposed)frame=requestAnimationFrame(paint);}
  const resizeObserver=new ResizeObserver(resize);
  const intersection=new IntersectionObserver(entries=>{shown=entries[0].isIntersecting;request();});
  const theme=new MutationObserver(changes=>{
    if(changes.some(c=>c.attributeName!=="data-motion"))build(model);
    else request();
  });
  theme.observe(document.documentElement,{attributes:true,attributeFilter:["data-theme","data-accent","data-motion"]});
  document.addEventListener("visibilitychange",request);
  reduce.addEventListener("change",request);
  resize();resizeObserver.observe(host);intersection.observe(host);
  return {build,highlight,pick,
    rotate(dx:number,dy:number){yaw=clamp(yaw+dx*.007,-1.1,1.1);tilt=clamp(tilt+dy*.006,.05,1.32);request();},
    zoomBy(delta:number){zoom=clamp(zoom+delta,.5,1.85);request();},
    reset(){zoom=1;yaw=-.27;tilt=.48;request();},
    dispose(){
      disposed=true;
      resizeObserver.disconnect();intersection.disconnect();theme.disconnect();
      document.removeEventListener("visibilitychange",request);
      reduce.removeEventListener("change",request);
      cancelAnimationFrame(frame);
      for(const obj of [mesh,grid,profile,marker,base])release(obj);
      renderer?.dispose();
      renderer?.forceContextLoss();
      active.remove();
    }
  };
}
