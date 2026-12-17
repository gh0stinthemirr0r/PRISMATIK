import { AmbientLight, BufferGeometry, Color, CubicBezierCurve3, DirectionalLight, Group, Line, LineBasicMaterial,
  Mesh, MeshStandardMaterial, OrthographicCamera, Points, PointsMaterial, Scene, SphereGeometry, Vector3, WebGLRenderer } from "three";
import type { NodePoint } from "./orbits";

export function galaxy(host:HTMLDivElement){
  const renderer=new WebGLRenderer({alpha:true,antialias:true,powerPreference:"low-power"});
  renderer.setPixelRatio(Math.min(devicePixelRatio,2));
  host.appendChild(renderer.domElement);
  const camera=new OrthographicCamera(-1,1,1,-1,.1,2000);
  camera.position.z=600;
  const scene=new Scene();
  const layer=new Group();
  const lamp=new DirectionalLight(0xffffff,3);
  lamp.position.set(-2,5,3);
  scene.add(new AmbientLight(0xffffff,1.4),lamp,layer);
  const clear=()=>{
    layer.traverse(obj=>{if(obj instanceof Mesh||obj instanceof Line||obj instanceof Points){
      obj.geometry.dispose();obj.material.dispose();
    }});
    layer.clear();
  };
  let last:NodePoint[]=[];
  function build(items:NodePoint[]){
    last=items;
    clear();
    const w=host.clientWidth,h=host.clientHeight;
    if(w<1||h<1)return;
    renderer.setSize(w,h);
    camera.left=-w/2;camera.right=w/2;camera.top=h/2;camera.bottom=-h/2;camera.updateProjectionMatrix();
    const style=getComputedStyle(host);
    const color=(name:string)=>new Color(style.getPropertyValue("--color-"+name).trim());
    const accent=color("brand-primary"),blue=color("chart-secondary");
    const sx=w*.394,sy=h*.353;
    for(let i=1;i<=14;i++){
      const r=i/12;
      const points=Array.from({length:181},(_,k)=>{
        const a=k*Math.PI/90;
        return new Vector3(sx*r*Math.cos(a),sy*r*Math.sin(a),-90);
      });
      layer.add(new Points(new BufferGeometry().setFromPoints(points),new PointsMaterial({
        color:i%3?blue:accent,size:i%3?1.15:1.9,transparent:true,opacity:i%3?.26:.56})));
    }
    items.forEach((node,i)=>{
      const finish=new Vector3(node.x*w/100,-node.y*h/100,node.y);
      const c=color(node.positive?"up":"down");
      if(i&&node.corr){
        const strength=Math.abs(node.corr.r);
        const path=new CubicBezierCurve3(new Vector3(),
          new Vector3(finish.x*.35+finish.y*.55,finish.y*.35-finish.x*.09,80),
          new Vector3(finish.x*.8+finish.y*.3,finish.y*.7-finish.x*.09,35),finish);
        const tone=node.corr.r>0?blue:accent;
        layer.add(new Line(new BufferGeometry().setFromPoints(path.getPoints(56)),
          new LineBasicMaterial({color:tone,transparent:true,opacity:.28+.68*strength})));
        const beads=Array.from({length:Math.round(5+strength*24)},(_,j)=>path.getPoint((j+1)/(6+strength*24)));
        layer.add(new Points(new BufferGeometry().setFromPoints(beads),new PointsMaterial({color:tone,size:2.6,transparent:true,opacity:.78})));
      }
      const body=new Mesh(new SphereGeometry(i?node.size:17,32,24),new MeshStandardMaterial({color:c,emissive:c,emissiveIntensity:.22,roughness:.34,metalness:.26}));
      body.position.copy(finish);
      layer.add(body);
    });
    renderer.render(scene,camera);
  }
  const observer=new ResizeObserver(()=>build(last));
  observer.observe(host);
  const theme=new MutationObserver(()=>build(last));
  theme.observe(document.documentElement,{attributes:true,attributeFilter:["data-theme","data-accent"]});
  return {build,dispose(){observer.disconnect();theme.disconnect();clear();renderer.dispose();renderer.domElement.remove();}};
}
