/**
 * Procedural surgical scalpel (#11-style pointed blade), ported from Brainiact's
 * src/js/scalpel/Scalpel.js (three r91) to current three.js and millimetre units.
 * The group's origin is the blade TIP; the instrument extends along local +Y.
 */
import * as THREE from 'three';

const UP = new THREE.Vector3(0, 1, 0);
/** Brainiact modelled the blade in its own units (~1.62 per mm); this keeps the blade ~33 mm long. */
const MM = 0.62;

function steel(color: number, roughness: number, metalness = 0.85): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness, side: THREE.DoubleSide });
}

export class Scalpel {
  readonly group = new THREE.Group();
  readonly approach = new THREE.Vector3(0, 1, 0); // unit vector from tip toward the handle
  private readonly halo: THREE.Mesh;

  constructor() {
    this.group.name = 'scalpel';
    const body = new THREE.Group();
    body.add(Scalpel.blade(), Scalpel.handle());
    body.scale.setScalar(MM);
    this.group.add(body);
    const { marker, halo } = Scalpel.tip();
    this.halo = halo;
    this.group.add(marker);
    this.group.traverse((o) => { o.frustumCulled = false; });
  }

  private static blade(): THREE.Mesh {
    const s = new THREE.Shape();
    s.moveTo(0, 0); // tip
    s.lineTo(-1.6, 38); // straight spine
    s.lineTo(-1.6, 44);
    s.lineTo(1.2, 44);
    s.lineTo(1.2, 54); // tang
    s.lineTo(4.4, 54);
    s.lineTo(4.4, 44);
    s.lineTo(6.8, 44);
    s.quadraticCurveTo(6.8, 26, 0, 0); // cutting edge
    const geo = new THREE.ExtrudeGeometry(s, {
      depth: 0.7, bevelEnabled: true, bevelThickness: 0.25, bevelSize: 0.25, bevelSegments: 2, curveSegments: 24,
    });
    geo.translate(0, 0, -0.35);
    const mesh = new THREE.Mesh(geo, steel(0xb7c2cf, 0.22));
    mesh.name = 'blade';
    return mesh;
  }

  private static handle(): THREE.Group {
    const g = new THREE.Group();
    const handleMat = steel(0x5d6b7c, 0.35);
    const gripMat = steel(0x2a323d, 0.6, 0.4);
    const bolster = new THREE.Mesh(new THREE.CylinderGeometry(4.2, 2.2, 8, 32), handleMat);
    bolster.position.y = 54;
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(4.6, 4.2, 112, 32), handleMat);
    shaft.position.y = 58 + 56;
    shaft.scale.z = 0.55;
    g.add(bolster, shaft);
    for (let i = 0; i < 9; i += 1) {
      const ridge = new THREE.Mesh(new THREE.TorusGeometry(4.5, 0.55, 8, 32), gripMat);
      ridge.rotation.x = Math.PI / 2;
      ridge.scale.y = 0.55;
      ridge.position.y = 72 + i * 4.5;
      g.add(ridge);
    }
    const cap = new THREE.Mesh(new THREE.SphereGeometry(4.2, 24, 16), handleMat);
    cap.position.y = 170;
    cap.scale.set(1, 0.6, 0.55);
    g.add(cap);
    return g;
  }

  private static tip(): { marker: THREE.Group; halo: THREE.Mesh } {
    const marker = new THREE.Group();
    const core = new THREE.Mesh(
      new THREE.SphereGeometry(1.1, 20, 14),
      new THREE.MeshBasicMaterial({ color: 0xff3355, depthTest: false, transparent: true }),
    );
    core.renderOrder = 10;
    const halo = new THREE.Mesh(
      new THREE.SphereGeometry(3, 24, 16),
      new THREE.MeshBasicMaterial({ color: 0xff3355, transparent: true, opacity: 0.25, depthWrite: false, depthTest: false }),
    );
    halo.renderOrder = 9;
    marker.add(core, halo);
    return { marker, halo };
  }

  /** Point the instrument so its handle lies along `dir` (from the tip outward). */
  setApproach(dir: THREE.Vector3): void {
    this.approach.copy(dir).normalize();
    this.group.quaternion.setFromUnitVectors(UP, this.approach);
  }

  get tip(): THREE.Vector3 {
    return this.group.position;
  }

  pulse(t: number): void {
    this.halo.scale.setScalar(1 + 0.25 * Math.sin(t * 4));
  }
}
