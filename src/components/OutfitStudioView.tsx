import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Minus,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { CANVAS_DRAFT_KEY, makeId } from '../lib/closetStore.ts';
import { daysSinceLabel } from '../lib/sorting.ts';
import { resolveGarmentImage } from '../lib/gapEngine.ts';
import { autoArrangeCanvas } from '../lib/styleEngine.ts';
import {
  CATEGORIES,
  type CanvasItemPlacement,
  type Category,
  type Garment,
  type Outfit,
} from '../types/closet.ts';

interface OutfitStudioViewProps {
  garments: Garment[];
  outfits: Outfit[];
  outfitTrayIds: string[];
  onClearTray: () => void;
  onSaveOutfit: (outfit: Outfit) => void;
  onDeleteOutfit: (outfitId: string) => void;
  onWearOutfit: (outfit: Outfit) => void;
  onInspectGarment: (garment: Garment) => void;
}

export function FlatLayPreview({
  canvas,
  garmentMap,
  onClickItem,
}: {
  canvas: CanvasItemPlacement[];
  garmentMap: Map<string, Garment>;
  onClickItem?: (garment: Garment) => void;
}) {
  const ordered = [...canvas].sort((a, b) => a.zIndex - b.zIndex);
  return (
    <div className="flatlay-preview" aria-hidden={!onClickItem}>
      {ordered.map((p) => {
        const g = garmentMap.get(p.garmentId);
        if (!g) return null;
        const baseWidth =
          g.category === 'Shoes'
            ? 24
            : g.category === 'Accessories'
              ? 18
              : g.category === 'Bottoms'
                ? 25
                : g.category === 'Tops'
                  ? 28
                  : 29;
        const resolved = resolveGarmentImage(g);
        return (
          <img
            key={p.garmentId}
            src={resolved.src || undefined}
            alt={g.name}
            className="flatlay-item-img"
            referrerPolicy={resolved.isExternal ? 'no-referrer' : undefined}
            data-high-lum={g.dominantLuminance >= 0.72 ? 'true' : undefined}
            style={{
              left: `${p.x}%`,
              top: `${p.y}%`,
              width: `${baseWidth * p.scale}%`,
              zIndex: p.zIndex,
              cursor: onClickItem ? 'pointer' : 'default',
            }}
            onClick={
              onClickItem
                ? (e) => {
                    e.stopPropagation();
                    onClickItem(g);
                  }
                : undefined
            }
          />
        );
      })}
    </div>
  );
}

export function OutfitStudioView({
  garments,
  outfits,
  outfitTrayIds,
  onClearTray,
  onSaveOutfit,
  onDeleteOutfit,
  onWearOutfit,
  onInspectGarment,
}: OutfitStudioViewProps) {
  const activeGarments = useMemo(
    () => garments.filter((g) => !g.archived),
    [garments],
  );
  const garmentMap = useMemo(
    () => new Map(garments.map((g) => [g.id, g])),
    [garments],
  );

  const [editing, setEditing] = useState<boolean>(() => {
    try {
      const saved = sessionStorage.getItem(CANVAS_DRAFT_KEY);
      return Boolean(saved);
    } catch {
      return false;
    }
  });
  const [editingId, setEditingId] = useState<string | null>(() => {
    try {
      const d = JSON.parse(sessionStorage.getItem(CANVAS_DRAFT_KEY) ?? 'null');
      return d?.editingId ?? null;
    } catch {
      return null;
    }
  });
  const [name, setName] = useState<string>(() => {
    try {
      const d = JSON.parse(sessionStorage.getItem(CANVAS_DRAFT_KEY) ?? 'null');
      return d?.name ?? '';
    } catch {
      return '';
    }
  });
  const [notes, setNotes] = useState<string>(() => {
    try {
      const d = JSON.parse(sessionStorage.getItem(CANVAS_DRAFT_KEY) ?? 'null');
      return d?.notes ?? '';
    } catch {
      return '';
    }
  });
  const [canvas, setCanvas] = useState<CanvasItemPlacement[]>(() => {
    try {
      const d = JSON.parse(sessionStorage.getItem(CANVAS_DRAFT_KEY) ?? 'null');
      return Array.isArray(d?.canvas) ? d.canvas : [];
    } catch {
      return [];
    }
  });
  const [selectedCanvasId, setSelectedCanvasId] = useState<string | null>(null);
  const [pickerCategory, setPickerCategory] = useState<'All' | Category>('All');

  useEffect(() => {
    try {
      if (editing) {
        sessionStorage.setItem(
          CANVAS_DRAFT_KEY,
          JSON.stringify({ editingId, name, notes, canvas }),
        );
      } else {
        sessionStorage.removeItem(CANVAS_DRAFT_KEY);
      }
    } catch {
      // Ignore storage errors
    }
  }, [editing, editingId, name, notes, canvas]);

  const stageRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    garmentId: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  // Auto-open canvas pre-loaded with staged "+ Outfit" tray pieces
  const trayAutoOpenedRef = useRef(false);
  useEffect(() => {
    // Pieces staged while a new look was unfinished join that look
    if (outfitTrayIds.length > 0 && editing && !editingId && !trayAutoOpenedRef.current) {
      trayAutoOpenedRef.current = true;
      setCanvas((prev) => {
        const top = prev.reduce((m, c) => Math.max(m, c.zIndex), 0);
        const added = outfitTrayIds
          .map((id) => garmentMap.get(id))
          .filter((g): g is Garment => Boolean(g && !g.archived))
          .filter((g) => !prev.some((c) => c.garmentId === g.id));
        return [
          ...prev,
          ...autoArrangeCanvas(added).map((c) => ({ ...c, zIndex: c.zIndex + top })),
        ];
      });
      onClearTray();
      return;
    }
    if (outfitTrayIds.length > 0 && !editing && !trayAutoOpenedRef.current) {
      trayAutoOpenedRef.current = true;
      const trayItems = outfitTrayIds
        .map((id) => garmentMap.get(id))
        .filter((g): g is Garment => Boolean(g && !g.archived));
      if (trayItems.length > 0) {
        setEditingId(null);
        setName('');
        setNotes('');
        setCanvas(autoArrangeCanvas(trayItems));
        setSelectedCanvasId(trayItems[0].id);
        setEditing(true);
      }
    }
    if (outfitTrayIds.length === 0) {
      trayAutoOpenedRef.current = false;
    }
  }, [outfitTrayIds, editing, editingId, garmentMap, onClearTray]);

  const pickerItems = useMemo(
    () =>
      pickerCategory === 'All'
        ? activeGarments
        : activeGarments.filter((g) => g.category === pickerCategory),
    [activeGarments, pickerCategory],
  );

  const selectedPlacement = useMemo(
    () => canvas.find((c) => c.garmentId === selectedCanvasId) ?? null,
    [canvas, selectedCanvasId],
  );

  const openNewCanvas = (seedIds: string[] = []) => {
    const items = seedIds
      .map((id) => garmentMap.get(id))
      .filter((g): g is Garment => Boolean(g && !g.archived));
    setEditingId(null);
    setName('');
    setNotes('');
    setCanvas(items.length ? autoArrangeCanvas(items) : []);
    setSelectedCanvasId(items[0]?.id ?? null);
    setEditing(true);
  };

  const openEditCanvas = (outfit: Outfit) => {
    setEditingId(outfit.id);
    setName(outfit.name);
    setNotes(outfit.notes);
    const validCanvas = outfit.canvas.filter((c) => garmentMap.has(c.garmentId));
    setCanvas(
      validCanvas.length
        ? validCanvas
        : autoArrangeCanvas(
            outfit.itemIds
              .map((id) => garmentMap.get(id))
              .filter((g): g is Garment => Boolean(g)),
          ),
    );
    setSelectedCanvasId(validCanvas[0]?.garmentId ?? null);
    setEditing(true);
  };

  const toggleItemOnCanvas = (garment: Garment) => {
    const exists = canvas.some((c) => c.garmentId === garment.id);
    if (exists) {
      setCanvas((prev) => prev.filter((c) => c.garmentId !== garment.id));
      if (selectedCanvasId === garment.id) setSelectedCanvasId(null);
      return;
    }
    const maxZ = canvas.reduce((m, c) => Math.max(m, c.zIndex), 0);
    const offset = (canvas.length % 4) * 6;
    const next: CanvasItemPlacement = {
      garmentId: garment.id,
      x: 42 + offset,
      y: 42 + offset,
      scale: garment.category === 'Shoes' ? 0.82 : garment.category === 'Accessories' ? 0.72 : 0.94,
      zIndex: maxZ + 1,
    };
    setCanvas((prev) => [...prev, next]);
    setSelectedCanvasId(garment.id);
  };

  const handlePointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    placement: CanvasItemPlacement,
  ) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setSelectedCanvasId(placement.garmentId);
    dragRef.current = {
      garmentId: placement.garmentId,
      startX: e.clientX,
      startY: e.clientY,
      origX: placement.x,
      origY: placement.y,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    const stage = stageRef.current;
    if (!d || !stage) return;
    const rect = stage.getBoundingClientRect();
    const dxPct = ((e.clientX - d.startX) / Math.max(1, rect.width)) * 100;
    const dyPct = ((e.clientY - d.startY) / Math.max(1, rect.height)) * 100;
    const nx = Math.max(8, Math.min(92, d.origX + dxPct));
    const ny = Math.max(10, Math.min(90, d.origY + dyPct));
    setCanvas((prev) =>
      prev.map((c) =>
        c.garmentId === d.garmentId ? { ...c, x: nx, y: ny } : c,
      ),
    );
  };

  const handlePointerUp = () => {
    dragRef.current = null;
  };

  const adjustScale = (delta: number) => {
    if (!selectedCanvasId) return;
    setCanvas((prev) =>
      prev.map((c) =>
        c.garmentId === selectedCanvasId
          ? { ...c, scale: Math.max(0.45, Math.min(1.65, Number((c.scale + delta).toFixed(2)))) }
          : c,
      ),
    );
  };

  const adjustLayer = (direction: 'up' | 'down') => {
    if (!selectedCanvasId) return;
    setCanvas((prev) => {
      const sorted = [...prev].sort((a, b) => a.zIndex - b.zIndex);
      const idx = sorted.findIndex((c) => c.garmentId === selectedCanvasId);
      const targetIdx = direction === 'up' ? idx + 1 : idx - 1;
      if (idx === -1 || targetIdx < 0 || targetIdx >= sorted.length) return prev;
      [sorted[idx], sorted[targetIdx]] = [sorted[targetIdx], sorted[idx]];
      return sorted.map((c, i) => ({ ...c, zIndex: i + 1 }));
    });
  };

  const handleAutoArrange = () => {
    const items = canvas
      .map((c) => garmentMap.get(c.garmentId))
      .filter((g): g is Garment => Boolean(g));
    setCanvas(autoArrangeCanvas(items));
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (canvas.length === 0) return;
    const now = new Date().toISOString();
    const existing = editingId ? outfits.find((o) => o.id === editingId) : null;
    const outfit: Outfit = {
      id: existing?.id ?? makeId(),
      name: name.trim() || `Look ${outfits.length + 1}`,
      notes: notes.trim(),
      itemIds: canvas.map((c) => c.garmentId),
      canvas,
      wearCount: existing?.wearCount ?? 0,
      lastWorn: existing?.lastWorn ?? null,
      isDemo: existing?.isDemo ?? false,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    onSaveOutfit(outfit);
    if (outfitTrayIds.length > 0 && !editingId) onClearTray();
    setEditing(false);
    setEditingId(null);
  };

  if (editing) {
    return (
      <main className="closet-container gallery-main" aria-label="Outfit canvas editor">
        <div className="studio-header-row">
          <div>
            <h2 className="section-title" style={{ fontSize: 30 }}>
              {editingId ? 'Edit look' : 'Outfit canvas'}
            </h2>
            <p className="view-subtitle">
              Drag to compose, adjust scale, and layer pieces from your active wardrobe.
            </p>
          </div>
          <div className="studio-header-actions">
            {canvas.length > 1 && (
              <button
                type="button"
                className="editorial-link-btn"
                onClick={handleAutoArrange}
              >
                Auto-arrange
              </button>
            )}
            <button
              type="button"
              className="secondary-action-btn"
              style={{ paddingInline: 14 }}
              onClick={() => {
                setEditing(false);
                setEditingId(null);
              }}
            >
              <X size={13} strokeWidth={1.5} />
              <span>Cancel</span>
            </button>
          </div>
        </div>

        <form className="canvas-workspace" onSubmit={handleSave}>
          <div className="canvas-column">
            <div
              ref={stageRef}
              className="outfit-stage"
              onPointerDown={() => setSelectedCanvasId(null)}
            >
              {canvas.length === 0 && (
                <div className="stage-empty-hint">
                  Select garments from the rail to compose your flat-lay.
                </div>
              )}
              {[...canvas]
                .sort((a, b) => a.zIndex - b.zIndex)
                .map((p) => {
                  const g = garmentMap.get(p.garmentId);
                  if (!g) return null;
                  const baseWidth =
                    g.category === 'Shoes'
                      ? 22
                      : g.category === 'Accessories'
                        ? 17
                        : g.category === 'Bottoms'
                          ? 23
                          : g.category === 'Tops'
                            ? 26
                            : 28;
                  const isSel = selectedCanvasId === p.garmentId;
                  return (
                    <div
                      key={p.garmentId}
                      className="canvas-piece"
                      data-selected={isSel ? 'true' : 'false'}
                      style={{
                        left: `${p.x}%`,
                        top: `${p.y}%`,
                        width: `${baseWidth * p.scale}%`,
                        zIndex: p.zIndex,
                      }}
                      onPointerDown={(e) => handlePointerDown(e, p)}
                      onPointerMove={handlePointerMove}
                      onPointerUp={handlePointerUp}
                      onPointerCancel={handlePointerUp}
                    >
                      <img
                        src={resolveGarmentImage(g).src || undefined}
                        alt={g.name}
                        draggable={false}
                        referrerPolicy={resolveGarmentImage(g).isExternal ? 'no-referrer' : undefined}
                        data-high-lum={g.dominantLuminance >= 0.72 ? 'true' : undefined}
                      />
                    </div>
                  );
                })}
            </div>

            {/* Quiet selected piece controls */}
            <div className="canvas-controls-bar">
              {selectedPlacement ? (
                <>
                  <span className="canvas-selected-name">
                    {garmentMap.get(selectedPlacement.garmentId)?.name}
                  </span>
                  <div className="canvas-ctrl-group">
                    <button
                      type="button"
                      className="circle-icon-btn"
                      aria-label="Smaller"
                      onClick={() => adjustScale(-0.1)}
                    >
                      <Minus size={14} strokeWidth={1.5} />
                    </button>
                    <input
                      type="range"
                      aria-label="Piece scale"
                      min={0.45}
                      max={1.65}
                      step={0.05}
                      value={selectedPlacement.scale}
                      className="scale-slider"
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        setCanvas((prev) =>
                          prev.map((c) =>
                            c.garmentId === selectedCanvasId
                              ? { ...c, scale: val }
                              : c,
                          ),
                        );
                      }}
                    />
                    <button
                      type="button"
                      className="circle-icon-btn"
                      aria-label="Larger"
                      onClick={() => adjustScale(0.1)}
                    >
                      <Plus size={14} strokeWidth={1.5} />
                    </button>
                    <button
                      type="button"
                      className="circle-icon-btn"
                      aria-label="Send backward"
                      onClick={() => adjustLayer('down')}
                    >
                      <ArrowDown size={14} strokeWidth={1.4} />
                    </button>
                    <button
                      type="button"
                      className="circle-icon-btn"
                      aria-label="Bring forward"
                      onClick={() => adjustLayer('up')}
                    >
                      <ArrowUp size={14} strokeWidth={1.4} />
                    </button>
                    <button
                      type="button"
                      className="circle-icon-btn"
                      aria-label="Remove from canvas"
                      onClick={() => {
                        const g = garmentMap.get(selectedPlacement.garmentId);
                        if (g) toggleItemOnCanvas(g);
                      }}
                    >
                      <Trash2 size={13.5} strokeWidth={1.4} />
                    </button>
                  </div>
                </>
              ) : (
                <span className="canvas-selected-name" style={{ color: 'var(--ink-muted)' }}>
                  Tap any piece on the canvas to resize or reorder layers.
                </span>
              )}
            </div>
          </div>

          <div className="picker-column">
            <div className="edit-field">
              <label htmlFor="outfit-name">Look name</label>
              <input
                id="outfit-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Rainy gallery walk"
              />
            </div>

            <div className="edit-field">
              <label htmlFor="outfit-notes">Notes</label>
              <input
                id="outfit-notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional occasion or layering note"
              />
            </div>

            <div className="picker-cat-row" role="tablist" aria-label="Filter pieces">
              {(['All', ...CATEGORIES] as const).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  role="tab"
                  aria-selected={pickerCategory === cat}
                  className="text-toggle"
                  aria-pressed={pickerCategory === cat}
                  onClick={() => setPickerCategory(cat)}
                >
                  {cat}
                </button>
              ))}
            </div>

            <div className="picker-grid">
              {pickerItems.map((g) => {
                const active = canvas.some((c) => c.garmentId === g.id);
                return (
                  <button
                    key={g.id}
                    type="button"
                    className="picker-tile"
                    data-selected={active ? 'true' : 'false'}
                    onClick={() => toggleItemOnCanvas(g)}
                    aria-label={`${active ? 'Remove' : 'Add'} ${g.name}`}
                  >
                    <img
                      src={resolveGarmentImage(g).src || undefined}
                      alt={g.name}
                      referrerPolicy={resolveGarmentImage(g).isExternal ? 'no-referrer' : undefined}
                      data-high-lum={g.dominantLuminance >= 0.72 ? 'true' : undefined}
                    />
                    {active && (
                      <span className="picker-check" aria-hidden="true">
                        <Check size={11} strokeWidth={2} />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <button
              type="submit"
              className="primary-action-btn"
              disabled={canvas.length === 0}
              style={{ marginTop: 'auto' }}
            >
              <span>Save look ({canvas.length})</span>
            </button>
          </div>
        </form>
      </main>
    );
  }

  return (
    <main className="closet-container gallery-main" aria-label="Saved outfits">
      <div className="studio-header-row">
        <div>
          <h2 className="section-title" style={{ fontSize: 32 }}>
            Saved looks
          </h2>
          <p className="view-subtitle">
            {outfits.length} {outfits.length === 1 ? 'outfit' : 'outfits'} composed from your archive.
          </p>
        </div>
        <button
          type="button"
          className="primary-action-btn"
          style={{ width: 'auto', paddingInline: 22 }}
          onClick={() => openNewCanvas(outfitTrayIds)}
        >
          <Plus size={14} strokeWidth={1.6} />
          <span>{outfitTrayIds.length > 0 ? `New look (${outfitTrayIds.length})` : 'New look'}</span>
        </button>
      </div>

      {outfits.length === 0 ? (
        <div className="empty-state">
          <h3 className="empty-title">No saved looks yet.</h3>
          <p className="empty-body">
            Open the canvas to layer garments by touch or mouse, or stage pieces directly from any Item Card.
          </p>
          <button
            type="button"
            className="editorial-link-btn"
            onClick={() => openNewCanvas()}
          >
            Compose first look
          </button>
        </div>
      ) : (
        <div className="outfits-grid">
          {outfits.map((outfit) => (
            <article key={outfit.id} className="outfit-card">
              <div className="outfit-card-visual">
                <FlatLayPreview
                  canvas={
                    outfit.canvas.length > 0
                      ? outfit.canvas
                      : autoArrangeCanvas(
                          outfit.itemIds
                            .map((id) => garmentMap.get(id))
                            .filter((g): g is Garment => Boolean(g)),
                        )
                  }
                  garmentMap={garmentMap}
                  onClickItem={onInspectGarment}
                />
              </div>

              <div className="outfit-card-body">
                <div className="outfit-card-head">
                  <h3 className="outfit-card-title">{outfit.name}</h3>
                  <span className="section-count tabular">
                    {outfit.itemIds.length} pieces
                  </span>
                </div>
                {outfit.notes && (
                  <p className="outfit-card-notes">{outfit.notes}</p>
                )}
                <p className="outfit-card-meta tabular">
                  {outfit.wearCount} {outfit.wearCount === 1 ? 'wear' : 'wears'}
                  {outfit.lastWorn ? ` · Last worn ${daysSinceLabel(outfit.lastWorn)}` : ' · Unworn'}
                </p>

                <div className="outfit-card-actions">
                  <button
                    type="button"
                    className="primary-action-btn"
                    style={{ height: 38, flex: 1 }}
                    onClick={() => onWearOutfit(outfit)}
                  >
                    Wore this look today
                  </button>
                  <button
                    type="button"
                    className="circle-icon-btn"
                    aria-label={`Edit ${outfit.name}`}
                    onClick={() => openEditCanvas(outfit)}
                  >
                    <Pencil size={14} strokeWidth={1.4} />
                  </button>
                  <button
                    type="button"
                    className="circle-icon-btn"
                    aria-label={`Delete ${outfit.name}`}
                    onClick={() => onDeleteOutfit(outfit.id)}
                  >
                    <Trash2 size={14} strokeWidth={1.4} />
                  </button>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </main>
  );
}
