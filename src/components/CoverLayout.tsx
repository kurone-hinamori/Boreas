import { useRef } from "react";
import { type BBox, moveBox, resizeBox, TEXT_ROLES, type TextBox } from "../lib/cover";

interface Props {
  boxes: TextBox[];
  selected: string | null;
  onSelect: (id: string) => void;
  onChange: (id: string, bbox: BBox) => void;
}

/**
 * 表紙の文字の枠を、場面の 3D 表示の上に重ねて見せる(Notos の ArtLayoutEditor の文字の枠と同じ操作)。
 * ドラッグで移動、右下の角で大きさを変える。位置は 0〜1000([上, 左, 下, 右])で持ち、% で並べる。
 * 3D の操作(カメラを回すなど)に伝わらないよう、枠の上のポインター操作はここで止める。
 */
export function CoverLayout({ boxes, selected, onSelect, onChange }: Props) {
  const root = useRef<HTMLDivElement>(null);

  const drag = (e: React.PointerEvent, box: TextBox, mode: "move" | "resize") => {
    e.stopPropagation();
    e.preventDefault();
    onSelect(box.id);
    const el = e.currentTarget as HTMLElement;
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // 合成したイベント(確認用のページ)では捕まえられない
    }
    const rect = root.current!.getBoundingClientRect();
    const start = { x: e.clientX, y: e.clientY, bbox: box.bbox };
    const move = (ev: PointerEvent) => {
      const dx = ((ev.clientX - start.x) / rect.width) * 1000;
      const dy = ((ev.clientY - start.y) / rect.height) * 1000;
      onChange(box.id, mode === "move" ? moveBox(start.bbox, dy, dx) : resizeBox(start.bbox, dy, dx));
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  return (
    <div ref={root} className="cover-layout">
      {boxes.map((b) => (
        <div
          key={b.id}
          className={`cover-box${selected === b.id ? " selected" : ""}`}
          style={{ top: `${b.bbox[0] / 10}%`, left: `${b.bbox[1] / 10}%`, height: `${(b.bbox[2] - b.bbox[0]) / 10}%`, width: `${(b.bbox[3] - b.bbox[1]) / 10}%` }}
          onPointerDown={(e) => drag(e, b, "move")}
          title={`${TEXT_ROLES[b.role].label}:ドラッグで移動、右下の角で大きさを変える`}
        >
          <span className="cover-box-label">{TEXT_ROLES[b.role].label}</span>
          <span className="cover-box-text">{b.text || "(文字なし)"}</span>
          <span className="cover-box-handle" onPointerDown={(e) => drag(e, b, "resize")} />
        </div>
      ))}
    </div>
  );
}
