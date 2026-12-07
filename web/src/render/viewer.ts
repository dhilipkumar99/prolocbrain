import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from 'three-mesh-bvh';
import type { Atlas } from '../core/atlas';
import type { DecodedMesh } from '../core/binio';
import { DIVERGING, hexToRgb, type RGB, zToUnit } from '../core/colormap';
import type { GeneLayer } from '../core/expression';
import type { MeshEntry, Vec3 } from '../core/types';
import { Scalpel } from './scalpel';

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

export type ColorMode =
  | { kind: 'anatomy' }
  | { kind: 'expression'; layer: GeneLayer; smooth: boolean; pooled: boolean };

export type SliceAxis = 'none' | 'x' | 'y' | 'z';

interface SurfaceRec {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  labels: Uint8Array;
  shade: Float32Array; // sulcal shading factor per vertex
  part: string;
}

interface DeepRec {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  label: number;
}

const NO_DATA: RGB = hexToRgb('#5b6270');
/** MNI axis -> direction of increasing coordinate in world space (root is rotated -90 deg about X). */
const AXIS_WORLD: Record<'x' | 'y' | 'z', THREE.Vector3> = {
  x: new THREE.Vector3(1, 0, 0),
  y: new THREE.Vector3(0, 0, -1),
  z: new THREE.Vector3(0, 1, 0),
};

/** Patch a standard material with a per-vertex label attribute and a highlighted-label uniform. */
function withHighlight(mat: THREE.MeshStandardMaterial, uniforms: { uHighlight: { value: number } }) {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uHighlight = uniforms.uHighlight;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aLabel;\nuniform float uHighlight;\nvarying float vHL;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvHL = abs(aLabel - uHighlight) < 0.5 ? 1.0 : 0.0;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vHL;')
      .replace('#include <dithering_fragment>',
        '#include <dithering_fragment>\ngl_FragColor.rgb = mix(gl_FragColor.rgb, gl_FragColor.rgb * 0.75 + vec3(0.30, 0.07, 0.13), vHL * 0.8);');
  };
  mat.customProgramCacheKey = () => 'prolocbrain-highlight';
}

export class Viewer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  /** All anatomy lives in MNI millimetres inside this group. */
  readonly root = new THREE.Group();
  readonly scalpel = new Scalpel();
  readonly surfaces: SurfaceRec[] = [];
  readonly deep: DeepRec[] = [];
  private readonly highlight = { uHighlight: { value: -1 } };
  private readonly clipPlane = new THREE.Plane(new THREE.Vector3(1, 0, 0), 1e4);
  private samplePoints: THREE.Points | null = null;
  private trajectory: THREE.Line;
  private clock = new THREE.Clock();
  private tween: { update: (t: number) => boolean } | null = null;
  /** Probe flight, separate from the camera tween so neither interrupts the other. */
  private probeTween: { update: (t: number) => boolean } | null = null;
  private readonly raycaster = new THREE.Raycaster();
  onFrame: (dt: number) => void = () => {};

  constructor(private readonly host: HTMLElement, readonly atlas: Atlas) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 0.95;
    this.renderer.localClippingEnabled = true;
    host.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(32, 1, 1, 4000);
    this.camera.position.set(-330, 95, -150);
    this.scene.add(this.camera);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 60;
    this.controls.maxDistance = 1200;
    this.controls.target.set(0, 10, 18);

    this.root.rotation.x = -Math.PI / 2; // MNI (x right, y anterior, z superior) -> three (x, z, -y)
    this.scene.add(this.root);
    this.addLights();

    this.scalpel.group.visible = false;
    this.root.add(this.scalpel.group);
    const tg = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, -1], 3));
    this.trajectory = new THREE.Line(tg, new THREE.LineDashedMaterial({
      color: 0xff6680, dashSize: 3, gapSize: 2, transparent: true, opacity: 0.6, depthWrite: false,
    }));
    this.trajectory.frustumCulled = false;
    this.root.add(this.trajectory);

    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    this.renderer.setAnimationLoop(() => this.frame());
  }

  private addLights(): void {
    // Soft studio environment for reflections (the steel scalpel is black without one).
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.35;
    pmrem.dispose();
    this.scene.add(new THREE.HemisphereLight(0xeef3ff, 0x1b2233, 0.8));
    const key = new THREE.DirectionalLight(0xffffff, 1.9);
    key.position.set(-0.4, 0.7, 1);
    this.camera.add(key);
    const rim = new THREE.DirectionalLight(0x9db8ff, 0.6);
    rim.position.set(0.8, -0.2, -1);
    this.camera.add(rim);
  }

  private resize(): void {
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
  }

  private frame(): void {
    const dt = this.clock.getDelta();
    if (this.tween && !this.tween.update(dt)) this.tween = null;
    if (this.probeTween && !this.probeTween.update(dt)) this.probeTween = null;
    this.controls.update();
    this.scalpel.pulse(this.clock.elapsedTime);
    this.onFrame(dt);
    this.renderer.render(this.scene, this.camera);
  }

  // ------------------------------------------------------------------ meshes ----

  addMeshes(entries: MeshEntry[], decoded: Map<string, DecodedMesh>): void {
    for (const e of entries) {
      const d = decoded.get(e.id);
      if (!d) continue;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(d.positions, 3));
      geo.setIndex(new THREE.BufferAttribute(d.indices, 1));
      geo.computeVertexNormals();
      const n = d.labels.length;
      geo.setAttribute('aLabel', new THREE.BufferAttribute(Float32Array.from(d.labels), 1));
      if (e.kind === 'surface') {
        geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
        const mat = new THREE.MeshStandardMaterial({
          vertexColors: true, roughness: 0.62, metalness: 0.0, side: THREE.DoubleSide,
          clippingPlanes: [this.clipPlane], transparent: false,
        });
        withHighlight(mat, this.highlight);
        const mesh = new THREE.Mesh(geo, mat);
        mesh.name = e.id;
        mesh.renderOrder = 2;
        geo.computeBoundsTree();
        const shade = new Float32Array(n);
        const p = d.positions;
        for (let i = 0; i < n; i += 1) {
          const s = this.atlas.sulc(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
          shade[i] = 1 - 0.5 * Math.min(1, s / 9) ** 0.8;
        }
        this.root.add(mesh);
        this.surfaces.push({ mesh, labels: d.labels, shade, part: e.part ?? '' });
      } else {
        const label = this.atlas.label(e.label ?? 0);
        const mat = new THREE.MeshStandardMaterial({ color: label.color, roughness: 0.45, metalness: 0.05 });
        withHighlight(mat, this.highlight);
        const mesh = new THREE.Mesh(geo, mat);
        mesh.name = e.id;
        mesh.renderOrder = 1;
        geo.computeBoundsTree();
        this.root.add(mesh);
        this.deep.push({ mesh, label: label.id });
      }
    }
    this.setCortexOpacity(1);
  }

  // ------------------------------------------------------------------ colour ----

  /**
   * Recolour every mesh. `focus` dims all labels outside the set (used to show where a cell type lives).
   * Expression smoothing is cached on a 2 mm grid: ~50k kernel evaluations instead of one per vertex.
   */
  setColors(mode: ColorMode, focus: Set<number> | null = null): void {
    const labelRgb = this.atlas.labels.map((l) => hexToRgb(l.color));
    const tmp: RGB = [0, 0, 0];
    const cache = new Map<number, number | null>();

    const valueAt = (layer: GeneLayer, x: number, y: number, z: number): number | null => {
      const key = ((Math.round(x / 2) + 256) * 512 + (Math.round(y / 2) + 256)) * 512 + (Math.round(z / 2) + 256);
      let v = cache.get(key);
      if (v === undefined) {
        v = layer.estimate([x, y, z], 6).value;
        cache.set(key, v);
      }
      return v;
    };

    const colorFor = (label: number, x: number, y: number, z: number, out: RGB): RGB => {
      if (mode.kind === 'anatomy') {
        const c = labelRgb[label] ?? NO_DATA;
        out[0] = c[0]; out[1] = c[1]; out[2] = c[2];
        return out;
      }
      const { layer } = mode;
      let v: number | null = null;
      if (mode.smooth) v = valueAt(layer, x, y, z);
      if (v === null) {
        const stat = layer.region(label, mode.pooled);
        v = stat ? stat[0] : null;
      }
      if (v === null) { out[0] = NO_DATA[0]; out[1] = NO_DATA[1]; out[2] = NO_DATA[2]; return out; }
      return DIVERGING.at(zToUnit(v, layer.limit), out);
    };

    for (const s of this.surfaces) {
      const pos = s.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      const col = s.mesh.geometry.getAttribute('color') as THREE.BufferAttribute;
      const p = pos.array as Float32Array;
      const c = col.array as Float32Array;
      for (let i = 0; i < s.labels.length; i += 1) {
        const lab = s.labels[i];
        colorFor(lab, p[i * 3], p[i * 3 + 1], p[i * 3 + 2], tmp);
        let k = s.shade[i];
        if (focus && !focus.has(lab)) {
          const g = (tmp[0] + tmp[1] + tmp[2]) / 3;
          tmp[0] = g * 0.35; tmp[1] = g * 0.37; tmp[2] = g * 0.42;
        } else if (focus) {
          k = Math.min(1.15, k * 1.15);
        }
        c[i * 3] = tmp[0] * k; c[i * 3 + 1] = tmp[1] * k; c[i * 3 + 2] = tmp[2] * k;
      }
      col.needsUpdate = true;
    }

    for (const d of this.deep) {
      const l = this.atlas.label(d.label);
      const [x, y, z] = l.centroid;
      colorFor(d.label, x, y, z, tmp);
      if (mode.kind === 'expression') {
        // Deep nuclei: prefer the region statistic (they are small and sample-dense).
        const stat = mode.layer.region(d.label, mode.pooled);
        if (stat) DIVERGING.at(zToUnit(stat[0], mode.layer.limit), tmp);
      }
      d.mesh.material.color.setRGB(tmp[0], tmp[1], tmp[2], THREE.SRGBColorSpace);
      const dim = focus && !focus.has(d.label);
      d.mesh.material.transparent = !!dim;
      d.mesh.material.opacity = dim ? 0.18 : 1;
      d.mesh.material.depthWrite = !dim;
    }
  }

  /** Allen sample locations as points coloured by expression (mirrored samples excluded). */
  setSamples(layer: GeneLayer | null, visible: boolean): void {
    if (this.samplePoints) {
      this.root.remove(this.samplePoints);
      this.samplePoints.geometry.dispose();
      (this.samplePoints.material as THREE.Material).dispose();
      this.samplePoints = null;
    }
    if (!layer || !visible) return;
    const s = layer.gene.samples;
    const n = s.x.length;
    const pos = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    const tmp: RGB = [0, 0, 0];
    for (let i = 0; i < n; i += 1) {
      pos[i * 3] = s.x[i]; pos[i * 3 + 1] = s.y[i]; pos[i * 3 + 2] = s.z[i];
      DIVERGING.at(zToUnit(s.v[i], layer.limit), tmp);
      col[i * 3] = tmp[0]; col[i * 3 + 1] = tmp[1]; col[i * 3 + 2] = tmp[2];
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const sprite = Viewer.discSprite();
    this.samplePoints = new THREE.Points(geo, new THREE.PointsMaterial({
      size: 3.2, vertexColors: true, map: sprite, alphaTest: 0.5, sizeAttenuation: true,
      clippingPlanes: [this.clipPlane],
    }));
    this.samplePoints.renderOrder = 3;
    this.root.add(this.samplePoints);
  }

  private static discSprite(): THREE.Texture {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d')!;
    g.beginPath(); g.arc(32, 32, 28, 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill();
    g.lineWidth = 6; g.strokeStyle = 'rgba(10,14,24,0.9)'; g.stroke();
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  // ---------------------------------------------------------------- display ----

  setPartVisible(part: string, visible: boolean): void {
    for (const s of this.surfaces) if (s.part === part) s.mesh.visible = visible;
  }

  setDeepVisible(visible: boolean): void {
    for (const d of this.deep) d.mesh.visible = visible;
  }

  /** Cortex/cerebellum/brainstem opacity; below 1 the surface becomes glass to reveal deep nuclei. */
  setCortexOpacity(opacity: number): void {
    for (const s of this.surfaces) {
      const m = s.mesh.material;
      const glass = opacity < 0.999;
      m.transparent = glass;
      m.opacity = opacity;
      m.depthWrite = !glass;
      m.side = glass ? THREE.FrontSide : THREE.DoubleSide;
      m.needsUpdate = true;
    }
  }

  /** Remove the part of the surfaces beyond a plane at `mm` along an MNI axis. */
  setSlice(axis: SliceAxis, mm: number, flip: boolean): void {
    if (axis === 'none') {
      this.clipPlane.set(new THREE.Vector3(1, 0, 0), 1e4);
      return;
    }
    // keep points where sign*(c - coord) >= 0
    const dir = AXIS_WORLD[axis];
    const sign = flip ? -1 : 1;
    this.clipPlane.normal.copy(dir).multiplyScalar(-sign);
    this.clipPlane.constant = sign * mm;
  }

  setHighlight(labelId: number): void {
    this.highlight.uHighlight.value = labelId;
  }

  // ------------------------------------------------------------------ probe ----

  setProbe(tip: Vec3, approach?: THREE.Vector3): void {
    this.probeTween = null; // a manual move wins over a flight in progress
    this.scalpel.group.visible = true;
    this.scalpel.tip.set(tip[0], tip[1], tip[2]);
    if (approach) this.scalpel.setApproach(approach);
    this.updateTrajectory();
  }

  probeTip(): Vec3 {
    const t = this.scalpel.tip;
    return [t.x, t.y, t.z];
  }

  /** Move along the blade: positive = deeper. */
  insert(mm: number): void {
    this.probeTween = null;
    this.scalpel.tip.addScaledVector(this.scalpel.approach, -mm);
    this.updateTrajectory();
  }

  private updateTrajectory(): void {
    const t = this.scalpel.tip;
    const a = t.clone().addScaledVector(this.scalpel.approach, -160);
    const pos = this.trajectory.geometry.getAttribute('position') as THREE.BufferAttribute;
    pos.setXYZ(0, t.x, t.y, t.z);
    pos.setXYZ(1, a.x, a.y, a.z);
    pos.needsUpdate = true;
    this.trajectory.computeLineDistances();
    this.trajectory.visible = this.scalpel.group.visible;
  }

  /** Stereotactic-style approach: withdraw along the current axis, then advance onto the target. */
  flyProbeTo(target: Vec3, onStep: () => void): void {
    const tip = this.scalpel.tip;
    const from = tip.clone();
    const goal = new THREE.Vector3(...target);
    const entry = goal.clone().addScaledVector(this.scalpel.approach, 110);
    const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
    let t = 0;
    let phase = 0;
    this.probeTween = {
      update: (dt) => {
        t += dt / (phase === 0 ? 0.6 : 1.2);
        const k = ease(Math.min(1, t));
        if (phase === 0) tip.lerpVectors(from, entry, k); else tip.lerpVectors(entry, goal, k);
        this.updateTrajectory();
        onStep();
        if (t >= 1) { t = 0; phase += 1; }
        return phase < 2;
      },
    };
  }

  /** Raycast the visible surfaces/deep meshes; returns the hit in MNI space with its surface normal. */
  pick(clientX: number, clientY: number): { point: Vec3; normal: THREE.Vector3; object: THREE.Object3D } | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    (this.raycaster as THREE.Raycaster & { firstHitOnly?: boolean }).firstHitOnly = true;
    const targets = [...this.surfaces.map((s) => s.mesh), ...this.deep.map((d) => d.mesh)].filter((m) => m.visible);
    const hits = this.raycaster.intersectObjects(targets, false);
    for (const h of hits) {
      const local = this.root.worldToLocal(h.point.clone());
      // Respect the slice plane: ignore hits on clipped-away geometry.
      if (this.surfaces.some((s) => s.mesh === h.object) && this.clipPlane.distanceToPoint(h.point) < 0) continue;
      const normal = h.face ? h.face.normal.clone() : new THREE.Vector3(0, 0, 1);
      // face normals are in the mesh's local (= MNI) frame; face the camera
      const camLocal = this.root.worldToLocal(this.camera.position.clone());
      if (normal.dot(camLocal.clone().sub(local)) < 0) normal.negate();
      return { point: [local.x, local.y, local.z], normal, object: h.object };
    }
    return null;
  }

  /** Camera presets in anatomical terms. */
  view(name: 'left' | 'right' | 'anterior' | 'posterior' | 'superior' | 'inferior'): void {
    const d = this.camera.position.distanceTo(this.controls.target);
    const dirs: Record<string, Vec3> = {
      left: [-1, 0, 0], right: [1, 0, 0], anterior: [0, 1, 0], posterior: [0, -1, 0], superior: [0, 0.001, 1], inferior: [0, 0.001, -1],
    };
    const v = new THREE.Vector3(...dirs[name]).applyEuler(this.root.rotation).normalize();
    const to = this.controls.target.clone().addScaledVector(v, d);
    const from = this.camera.position.clone();
    let t = 0;
    this.tween = {
      update: (dt) => {
        t = Math.min(1, t + dt / 0.8);
        const k = 1 - (1 - t) ** 3;
        this.camera.position.lerpVectors(from, to, k);
        return t < 1;
      },
    };
  }

  screenshot(): string {
    this.renderer.render(this.scene, this.camera);
    return this.renderer.domElement.toDataURL('image/png');
  }

  /** Project an MNI point to CSS pixels in the host element (null when behind the camera). */
  project(p: Vec3): { x: number; y: number } | null {
    const v = this.root.localToWorld(new THREE.Vector3(...p)).project(this.camera);
    if (v.z > 1) return null;
    return { x: ((v.x + 1) / 2) * this.host.clientWidth, y: ((1 - v.y) / 2) * this.host.clientHeight };
  }
}
