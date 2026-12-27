import * as THREE from "three";

// 小物(バット・剣など)。寸法は実際の大きさ(cm)。3D では型と寸法から目安の形を作る(設計書 5.5.1)。

export const PROP_KINDS = {
  bat: { label: "バット", en: "baseball bat", long: true, size: { lengthCm: 84, widthCm: 6.6, heightCm: 0 } },
  sword: { label: "剣", en: "sword", long: true, size: { lengthCm: 100, widthCm: 5, heightCm: 0 } },
  stick: { label: "棒・杖", en: "stick", long: true, size: { lengthCm: 120, widthCm: 3, heightCm: 0 } },
  cylinder: { label: "円柱", en: "cylinder", long: true, size: { lengthCm: 30, widthCm: 8, heightCm: 0 } },
  ball: { label: "球", en: "ball", long: false, size: { lengthCm: 22, widthCm: 22, heightCm: 0 } },
  box: { label: "箱", en: "box", long: false, size: { lengthCm: 40, widthCm: 30, heightCm: 30 } },
  plate: { label: "板・盾", en: "flat board", long: true, size: { lengthCm: 60, widthCm: 45, heightCm: 3 } },
} as const;

export type PropKind = keyof typeof PROP_KINDS;

/** 小物の色(人物の色と重ならない色)。下絵では、この色の物 = この小物、とプロンプトで伝える */
export const PROP_COLORS = [
  { hex: 0x8a4fd0, en: "PURPLE" },
  { hex: 0x22b8c8, en: "CYAN" },
  { hex: 0xe8d020, en: "YELLOW" },
  { hex: 0xe060b0, en: "PINK" },
] as const;

export interface PropShape {
  kind: PropKind;
  lengthCm: number;
  widthCm: number;
  /** 箱の高さ。板と剣では厚さ(剣の 0 は、幅から決める) */
  heightCm: number;
  /** 棒の先の太さ(ないときは widthCm と同じ)。Euros の装備品から */
  tipCm?: number;
  /** 剣の柄の長さ(ないときは全長から決める)。Euros の装備品から */
  gripCm?: number;
  /** 手で持つ位置(長い物の、根元からの割合 0〜1) */
  grip: number;
}

/**
 * 小物の 3D の目安。長い物は +Y の向きに伸ばし、持つ位置を原点にする。
 * 置く物(箱・球)は、底を原点にする
 */
export function propMesh(shape: PropShape, color: number): THREE.Group {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.1 });
  const L = shape.lengthCm / 100;
  const W = shape.widthCm / 100;
  const H = shape.heightCm / 100;
  const add = (geo: THREE.BufferGeometry, y: number) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.y = y;
    g.add(m);
    return m;
  };
  const base = -shape.grip * L;
  switch (shape.kind) {
    case "bat": {
      // 先が太い円柱(グリップは太さの 0.4 倍)
      add(new THREE.CylinderGeometry(W / 2, W * 0.2, L, 20), base + L / 2);
      add(new THREE.SphereGeometry(W * 0.28, 12, 8), base);
      break;
    }
    case "sword": {
      const grip = shape.gripCm ? Math.min(shape.gripCm / 100, L * 0.9) : L * 0.22;
      add(new THREE.CylinderGeometry(W * 0.18, W * 0.18, grip, 12), base + grip / 2);
      add(new THREE.BoxGeometry(W * 3.2, W * 0.25, W * 0.5), base + grip);
      const blade = add(new THREE.BoxGeometry(W, L - grip, H || W * 0.12), base + grip + (L - grip) / 2);
      blade.castShadow = false;
      break;
    }
    case "stick":
    case "cylinder":
      add(new THREE.CylinderGeometry((shape.tipCm ?? shape.widthCm) / 200, W / 2, L, shape.kind === "stick" ? 14 : 24), base + L / 2);
      break;
    case "plate":
      add(new THREE.BoxGeometry(W, L, H), base + L / 2);
      break;
    case "ball":
      add(new THREE.SphereGeometry(L / 2, 24, 16), L / 2);
      break;
    case "box": {
      const m = new THREE.Mesh(new THREE.BoxGeometry(L, H, W), mat);
      m.position.y = H / 2;
      g.add(m);
      break;
    }
  }
  return g;
}

/** 小物を置いたときの、持つ位置と上下の向き(板・盾は中ほどを持って立てる) */
export function propPlacement(kind: PropKind, held: boolean): { grip: number; pitch: number } {
  if (kind === "plate") return { grip: 0.5, pitch: held ? 90 : 0 };
  return PROP_KINDS[kind].long ? { grip: 0.12, pitch: 60 } : { grip: 0.5, pitch: 0 };
}

/** 人物から見た左右 yaw・上下 pitch(度)を向きにする(+Z が前、+X が左、+Y が上) */
export function dirFromAngles(yaw: number, pitch: number): [number, number, number] {
  const y = THREE.MathUtils.degToRad(yaw);
  const p = THREE.MathUtils.degToRad(pitch);
  return [Math.cos(p) * Math.sin(y), Math.sin(p), Math.cos(p) * Math.cos(y)];
}

// ---------------------------------------------------------------- Euros の装備品(読むだけ)

/** Boreas が使う分だけの Euros の装備品(形は Euros の docs/character-format.md) */
export interface EurosEquipment {
  id: string;
  name?: string;
  /** 見た目の説明 */
  description?: { ja?: string; en?: string };
  /** 3D の目安の型(EQUIPMENT_FORMS)。ないこともある */
  form?: string;
  /** 寸法(cm)。使う項目は型ごとに決まっている。ない項目もある */
  size?: Partial<Record<"length" | "diameter" | "tipDiameter" | "width" | "thickness" | "gripLength", number>>;
  /** 見本の画像("refs/<id>.png" など) */
  image?: string;
}

/** Euros の型 → 小物の型 */
const EQUIPMENT_FORMS: Record<string, PropKind> = { rod: "stick", blade: "sword", box: "box", cylinder: "cylinder", plate: "plate", sphere: "ball" };

/** 型がないとき、名前と説明から小物の型を決める */
const KIND_WORDS: [RegExp, PropKind][] = [
  [/\bbat\b|バット/i, "bat"],
  [/shield|盾/i, "plate"],
  [/blade|sword|knife|katana|刃|剣|刀|ナイフ/i, "sword"],
  [/\brod\b|stick|staff|pole|spear|棒|杖|槍/i, "stick"],
  [/cylinder|tube|円柱|筒/i, "cylinder"],
  [/\bball\b|sphere|\borb\b|球|玉/i, "ball"],
];

/** 装備品の型と寸法(cm)を、小物の形にする。型がなければ名前と説明から決める(決まらなければ箱)。足りない寸法は小物の型の初期値 */
export function equipmentShape(e: EurosEquipment): Omit<PropShape, "grip"> {
  const text = `${e.name ?? ""} ${e.description?.en ?? ""} ${e.description?.ja ?? ""}`;
  const formKind = EQUIPMENT_FORMS[e.form ?? ""];
  const kind = formKind ?? KIND_WORDS.find(([re]) => re.test(text))?.[1] ?? "box";
  const d = PROP_KINDS[kind].size;
  // 寸法の意味は型で決まるので、知っている型がなければ使わない
  const s = formKind ? (e.size ?? {}) : {};
  const { length = d.lengthCm, thickness } = s;
  switch (kind) {
    case "ball": {
      const diameter = s.diameter ?? d.lengthCm;
      return { kind, lengthCm: diameter, widthCm: diameter, heightCm: 0 };
    }
    case "stick":
      return { kind, lengthCm: length, widthCm: s.diameter ?? d.widthCm, heightCm: 0, ...(s.tipDiameter ? { tipCm: s.tipDiameter } : {}) };
    case "cylinder":
      return { kind, lengthCm: length, widthCm: s.diameter ?? d.widthCm, heightCm: 0 };
    case "sword":
      return { kind, lengthCm: length, widthCm: s.width ?? d.widthCm, heightCm: thickness ?? 0, ...(s.gripLength ? { gripCm: s.gripLength } : {}) };
    case "box":
      // 長い辺を横にして立てる(鞄や本の向き)
      return { kind, lengthCm: length, widthCm: thickness ?? d.widthCm, heightCm: s.width ?? d.heightCm };
    default:
      return { kind, lengthCm: length, widthCm: s.width ?? d.widthCm, heightCm: thickness ?? d.heightCm };
  }
}
