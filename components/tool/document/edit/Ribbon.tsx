"use client";

import { useState, type ReactNode, type RefObject } from "react";
import {
  AlignLeft,
  ArrowUpRight,
  Barcode,
  BookMarked,
  CalendarDays,
  Check,
  CheckSquare,
  CircleDot,
  Crop,
  Dot,
  Eraser,
  EyeOff,
  FilePlus2,
  FileText,
  FolderOpen,
  Grid3x3,
  Highlighter,
  ImagePlus,
  Info,
  Keyboard,
  Link2,
  List,
  Maximize2,
  MessageSquare,
  Minimize2,
  Minus,
  MousePointer2,
  Omega,
  Palette,
  PanelLeft,
  PanelTop,
  Pencil,
  Pentagon,
  Plus,
  Printer,
  QrCode,
  Ruler,
  Scaling,
  Search,
  Shapes,
  Signature,
  SquareCheck,
  SquareDashed,
  Strikethrough,
  Table2,
  TextCursorInput,
  Type,
  Underline,
  Waves,
  Droplets,
  X,
} from "lucide-react";
import { SaveKey } from "./SaveMenu";
import { ShapeGrid } from "./ShapeGrid";
import { insertTable } from "./commands";
import type { Tool } from "./model";
import { sizeLabel } from "./pages";
import type { Format } from "./store";
import { STAMPS, addDate, addStamp } from "./stamps";
import { useEditor, type EditorStore } from "./store";
import { BarButton, Caret, Head, MenuRow, NumberBox, Pop, PopHead, QUIET } from "./ui";

const ICON = { size: 18, strokeWidth: 1.9, "aria-hidden": true } as const;
const SMALL = { size: 17, strokeWidth: 1.9, "aria-hidden": true } as const;

export type DialogName =
  | "new"
  | "size"
  | "bands"
  | "watermark"
  | "paper"
  | "symbols"
  | "qr"
  | "barcode"
  | "properties"
  | "bookmarks"
  | "shortcuts"
  | "sign"
  | "save";

type Choice = { tool: Tool; label: string; icon: ReactNode; hint?: string };

const DRAWING: Choice[] = [
  { tool: "pen", label: "Pen", icon: <Pencil {...SMALL} />, hint: "P" },
  { tool: "marker", label: "Marker", icon: <Highlighter {...SMALL} /> },
  { tool: "polygon", label: "Corner by corner", icon: <Pentagon {...SMALL} /> },
  { tool: "line", label: "Line", icon: <Minus {...SMALL} />, hint: "L" },
  { tool: "arrow", label: "Arrow", icon: <ArrowUpRight {...SMALL} /> },
];
const MARKS: Choice[] = [
  { tool: "highlight", label: "Highlight", icon: <Highlighter {...SMALL} />, hint: "H" },
  { tool: "underline", label: "Underline", icon: <Underline {...SMALL} /> },
  { tool: "strike", label: "Strike out", icon: <Strikethrough {...SMALL} /> },
  { tool: "squiggle", label: "Wavy line", icon: <Waves {...SMALL} /> },
  { tool: "note", label: "Comment", icon: <MessageSquare {...SMALL} />, hint: "N" },
];
const ERASING: Choice[] = [
  { tool: "whiteout", label: "Erase", icon: <Eraser {...SMALL} />, hint: "W" },
  { tool: "redact", label: "Black out for good", icon: <EyeOff {...SMALL} /> },
];
const TICKS: Choice[] = [
  { tool: "check", label: "Tick", icon: <Check {...SMALL} /> },
  { tool: "cross", label: "Cross", icon: <X {...SMALL} /> },
  { tool: "dot", label: "Dot", icon: <Dot {...SMALL} strokeWidth={5} /> },
];
const FIELDS: Choice[] = [
  { tool: "field-text", label: "Text box", icon: <TextCursorInput {...SMALL} /> },
  { tool: "field-multiline", label: "Long text box", icon: <AlignLeft {...SMALL} /> },
  { tool: "field-check", label: "Checkbox", icon: <SquareCheck {...SMALL} /> },
  { tool: "field-radio", label: "One of several", icon: <CircleDot {...SMALL} /> },
  { tool: "field-list", label: "Drop-down list", icon: <List {...SMALL} /> },
  { tool: "field-sign", label: "Place to sign", icon: <Signature {...SMALL} /> },
];

function Key({
  label,
  icon,
  active,
  disabled,
  onClick,
  hint,
  caret,
  buttonRef,
  expanded,
  slot,
}: {
  label: string;
  icon: ReactNode;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  hint?: string;
  caret?: boolean;
  buttonRef?: RefObject<HTMLButtonElement>;
  expanded?: boolean;
  slot?: string;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      title={hint ? `${label} (${hint})` : label}
      aria-label={label}
      aria-pressed={active}
      aria-expanded={expanded}
      disabled={disabled}
      data-slot={slot}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className="ped-key"
    >
      <span className="relative grid place-items-center">
        {icon}
        {caret ? (
          <span className="ped-caret absolute left-full top-1/2 ml-[2px] -translate-y-1/2">
            <Caret open={expanded} size={10} />
          </span>
        ) : null}
      </span>
      <span className="ped-word">{label}</span>
    </button>
  );
}

function Menu({
  label,
  icon,
  width = 220,
  active,
  children,
  hint,
}: {
  label: string;
  icon: ReactNode;
  width?: number;
  active?: boolean;
  hint?: string;
  children: (close: () => void) => ReactNode;
}) {
  return (
    <Pop
      label={label}
      width={width}
      button={(open, toggle, ref) => (
        <Key
          label={label}
          icon={icon}
          hint={hint}
          caret
          active={active}
          expanded={open}
          onClick={toggle}
          buttonRef={ref}
        />
      )}
    >
      {children}
    </Pop>
  );
}

function Choices({ store, list, close }: { store: EditorStore; list: Choice[]; close: () => void }) {
  const tool = useEditor(store, (s) => s.view.tool);
  return (
    <>
      {list.map((choice) => (
        <MenuRow
          key={choice.tool}
          label={choice.label}
          icon={choice.icon}
          hint={choice.hint}
          active={tool === choice.tool}
          onClick={() => {
            store.setTool(choice.tool);
            close();
          }}
        />
      ))}
    </>
  );
}

const big = (icon: ReactNode) => <span className="grid place-items-center [&_svg]:h-[18px] [&_svg]:w-[18px]">{icon}</span>;

/** So many rows, so many columns: drag over the squares, as in Word. */
function TablePick({ onPick }: { onPick: (rows: number, cols: number) => void }) {
  const [over, setOver] = useState<{ r: number; c: number } | null>(null);
  const [rows, setRows] = useState(4);
  const [cols, setCols] = useState(3);
  return (
    <>
      <PopHead aside={over ? `${over.r + 1} rows, ${over.c + 1} columns` : "Choose a size"}>Table</PopHead>
      <div data-room="document" className="px-5 pb-5">
      <div className="grid grid-cols-10 gap-[5px]" onPointerLeave={() => setOver(null)}>
        {Array.from({ length: 80 }, (_, i) => {
          const r = Math.floor(i / 10);
          const c = i % 10;
          const on = over !== null && r <= over.r && c <= over.c;
          return (
            <button
              key={i}
              type="button"
              aria-label={`${r + 1} by ${c + 1}`}
              onMouseDown={(event) => event.preventDefault()}
              onPointerEnter={() => setOver({ r, c })}
              onFocus={() => setOver({ r, c })}
              onClick={() => onPick(r + 1, c + 1)}
              className={`h-[22px] rounded-[6px] transition-colors duration-100 ${on ? "bg-[var(--room,rgb(var(--c-ink)))]" : "bg-hover"}`}
            />
          );
        })}
      </div>
      <div className="mt-4 flex items-center gap-2 text-[13.5px] text-muted">
        <NumberBox label="Rows" value={rows} min={1} max={200} width={36} onChange={setRows} />
        rows
        <NumberBox label="Columns" value={cols} min={1} max={40} width={34} onChange={setCols} />
        cols
        <button
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onPick(rows, cols)}
          className="fb-btn ml-auto"
        >
          Add
        </button>
      </div>
      <p className="mt-4 text-[13px] leading-snug text-faint">You can also paste cells from Excel or Sheets.</p>
      </div>
    </>
  );
}

/** The top row: the file, the tools, and the way out. */
export function Ribbon({
  store,
  rail,
  onRail,
  onImage,
  onFind,
  onOpen,
  onAddFiles,
  onPrint,
  onDialog,
  onSave,
  onClose,
  full,
  onFull,
  spot,
}: {
  store: EditorStore;
  rail: boolean;
  onRail: () => void;
  onImage: () => void;
  onFind: () => void;
  onOpen: () => void;
  onAddFiles: () => void;
  onPrint: () => void;
  onDialog: (name: DialogName) => void;
  /** Saves in this kind of file at once. */
  onSave: (format: Format) => void;
  onClose: () => void;
  full: boolean;
  onFull: () => void;
  /** The middle of what is on screen. */
  spot: () => { page: string; x: number; y: number } | null;
}) {
  const tool = useEditor(store, (s) => s.view.tool);
  const find = useEditor(store, (s) => s.view.find.open);
  const dirty = useEditor(store, (s) => s.view.dirty);
  const prefs = useEditor(store, (s) => s.view.prefs);
  const gap = <span aria-hidden className="ped-gap" />;
  const on = (list: Choice[]) => list.find((choice) => choice.tool === tool);
  const drawing = on(DRAWING);
  const marking = on(MARKS);
  const erasing = on(ERASING);
  const filling = on([...TICKS, ...FIELDS]);

  return (
    <div data-slot="ribbon" className="ped-top">
      {/* The file. */}
      <div className="ped-pill ped-file">
        <NameBox store={store} />
        <Menu label="File" icon={<FileText {...ICON} />} width={250}>
          {(close) => {
            const go = (work: () => void) => () => {
              close();
              work();
            };
            return (
              <>
                <MenuRow label="New document" icon={<Plus {...SMALL} />} onClick={go(() => onDialog("new"))} />
                <MenuRow
                  label="Open another file"
                  icon={<FolderOpen {...SMALL} />}
                  hint="Ctrl O"
                  onClick={go(onOpen)}
                />
                <MenuRow label="Add a file to this one" icon={<FilePlus2 {...SMALL} />} onClick={go(onAddFiles)} />
                <MenuRow label="Print" icon={<Printer {...SMALL} />} hint="Ctrl P" onClick={go(onPrint)} />
                <MenuRow
                  label="Bookmarks"
                  icon={<BookMarked {...SMALL} />}
                  onClick={go(() => onDialog("bookmarks"))}
                />
                <MenuRow
                  label="Title, author and keywords"
                  icon={<Info {...SMALL} />}
                  onClick={go(() => onDialog("properties"))}
                />
                <MenuRow
                  label="Keyboard shortcuts"
                  icon={<Keyboard {...SMALL} />}
                  hint="?"
                  onClick={go(() => onDialog("shortcuts"))}
                />
              </>
            );
          }}
        </Menu>
        <Key label="Pages" icon={<PanelLeft {...ICON} />} active={rail} onClick={onRail} />
        <CloseFile dirty={dirty} onClose={onClose}>
          {(open, press, ref) => (
            <button
              ref={ref}
              type="button"
              aria-label="Close this file"
              title="Close this file"
              aria-expanded={open}
              data-slot="file-close"
              onClick={press}
              className="ped-round ped-wide mx-0.5"
            >
              <X size={17} strokeWidth={1.9} aria-hidden />
            </button>
          )}
        </CloseFile>
      </div>

      {/* The tools. */}
      <div className="ped-pill ped-tools">
        <Key
          label="Edit"
          hint="V"
          icon={<MousePointer2 {...ICON} />}
          active={tool === "select"}
          onClick={() => store.setTool("select")}
        />
        <Key
          label="Text"
          hint="T"
          icon={<Type {...ICON} />}
          active={tool === "text"}
          onClick={() => store.setTool("text")}
        />
        {gap}
        <Menu label="Table" icon={<Table2 {...ICON} />} width={326}>
          {(close) => (
            <TablePick
              onPick={(rows, cols) => {
                close();
                insertTable(store, rows, cols, spot());
              }}
            />
          )}
        </Menu>
        <Key label="Image" icon={<ImagePlus {...ICON} />} onClick={onImage} />
        <Menu label="Shapes" icon={<Shapes {...ICON} />} width={348} active={tool.startsWith("shape:")}>
          {(close) => (
            <ShapeGrid
              active={tool.startsWith("shape:") ? tool.slice(6) : undefined}
              onPick={(kind) => {
                store.setTool(`shape:${kind}`);
                close();
              }}
            />
          )}
        </Menu>
        <Menu label="Insert" icon={<Plus {...ICON} />} active={tool === "link"} width={226}>
          {(close) => {
            const go = (work: () => void) => () => {
              close();
              work();
            };
            return (
              <>
                <MenuRow
                  label="Link"
                  icon={<Link2 {...SMALL} />}
                  hint="Ctrl K"
                  onClick={go(() => store.setTool("link"))}
                />
                <MenuRow
                  label="Comment"
                  icon={<MessageSquare {...SMALL} />}
                  hint="N"
                  onClick={go(() => store.setTool("note"))}
                />
                <MenuRow label="Symbol" icon={<Omega {...SMALL} />} onClick={go(() => onDialog("symbols"))} />
                <MenuRow label="QR code" icon={<QrCode {...SMALL} />} onClick={go(() => onDialog("qr"))} />
                <MenuRow label="Barcode" icon={<Barcode {...SMALL} />} onClick={go(() => onDialog("barcode"))} />
                <MenuRow
                  label="Today’s date"
                  icon={<CalendarDays {...SMALL} />}
                  onClick={go(() => addDate(store, spot()))}
                />
                <MenuRow
                  label="Blank page"
                  icon={<Plus {...SMALL} />}
                  sound="page"
                  onClick={go(() => store.addBlank())}
                />
                <MenuRow label="Document" icon={<FilePlus2 {...SMALL} />} onClick={go(onAddFiles)} />
              </>
            );
          }}
        </Menu>
        {gap}
        <Menu
          label="Draw"
          icon={drawing ? big(drawing.icon) : <Pencil {...ICON} />}
          active={Boolean(drawing)}
          width={210}
        >
          {(close) => <Choices store={store} list={DRAWING} close={close} />}
        </Menu>
        <Menu
          label="Mark"
          icon={marking ? big(marking.icon) : <Highlighter {...ICON} />}
          active={Boolean(marking)}
          width={210}
        >
          {(close) => <Choices store={store} list={MARKS} close={close} />}
        </Menu>
        <Menu
          label="Erase"
          icon={erasing ? big(erasing.icon) : <Eraser {...ICON} />}
          active={Boolean(erasing)}
          width={220}
        >
          {(close) => <Choices store={store} list={ERASING} close={close} />}
        </Menu>
        {gap}
        <Menu label="Sign" icon={<Signature {...ICON} />} width={268}>
          {(close) => (
            <>
              <MenuRow
                label="Signature"
                icon={<Signature {...SMALL} />}
                onClick={() => {
                  close();
                  onDialog("sign");
                }}
              />
              <MenuRow
                label="Today’s date"
                icon={<CalendarDays {...SMALL} />}
                onClick={() => {
                  close();
                  addDate(store, spot());
                }}
              />
              <Head>Stamps</Head>
              <div className="grid grid-cols-2 gap-x-3 gap-y-2.5 px-5 pb-5 pt-1.5">
                {STAMPS.map((stamp) => (
                  <button
                    key={stamp.text}
                    type="button"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      close();
                      addStamp(store, stamp, spot());
                    }}
                    className="ped-stamp"
                    style={{ color: stamp.color, borderColor: stamp.color }}
                  >
                    {stamp.text}
                  </button>
                ))}
              </div>
            </>
          )}
        </Menu>
        <Menu label="Forms" icon={filling ? big(filling.icon) : <CheckSquare {...ICON} />} active={Boolean(filling)}>
          {(close) => (
            <>
              <Choices store={store} list={TICKS} close={close} />
              <Head>Fields to fill in</Head>
              <Choices store={store} list={FIELDS} close={close} />
            </>
          )}
        </Menu>
        {gap}
        <Menu label="Page" icon={<PanelTop {...ICON} />} active={tool === "crop"} width={276}>
          {(close) => {
            const go = (work: () => void) => () => {
              close();
              work();
            };
            return (
              <>
                <MenuRow
                  label="Size and margins"
                  icon={<Scaling {...SMALL} />}
                  hint={store.here ? `${sizeLabel(store.here)} pt` : undefined}
                  onClick={go(() => onDialog("size"))}
                />
                <MenuRow label="Crop" icon={<Crop {...SMALL} />} onClick={go(() => store.setTool("crop"))} />
                <MenuRow
                  label="Header, footer, page numbers"
                  icon={<PanelTop {...SMALL} />}
                  onClick={go(() => onDialog("bands"))}
                />
                <MenuRow label="Watermark" icon={<Droplets {...SMALL} />} onClick={go(() => onDialog("watermark"))} />
                <MenuRow label="Paper colour" icon={<Palette {...SMALL} />} onClick={go(() => onDialog("paper"))} />
                <Head>On screen</Head>
                <MenuRow
                  label="Margin lines"
                  icon={<SquareDashed {...SMALL} />}
                  on={prefs.margins}
                  onClick={() => store.setPrefs({ margins: !prefs.margins })}
                />
                <MenuRow
                  label="Rulers"
                  icon={<Ruler {...SMALL} />}
                  on={prefs.rulers}
                  onClick={() => store.setPrefs({ rulers: !prefs.rulers })}
                />
                <MenuRow
                  label="Grid"
                  icon={<Grid3x3 {...SMALL} />}
                  on={prefs.grid}
                  onClick={() => store.setPrefs({ grid: !prefs.grid })}
                />
              </>
            );
          }}
        </Menu>
      </div>

      {/* The way out. */}
      <div className="ped-pill ped-out">
        <Key label="Find" hint="Ctrl F" icon={<Search {...ICON} />} active={find} onClick={onFind} />
        <span className="ped-phone">
          <CloseFile dirty={dirty} onClose={onClose}>
            {(open, press, ref) => (
              <Key
                label="Close"
                icon={<X {...ICON} />}
                onClick={press}
                buttonRef={ref}
                expanded={open}
                slot="file-close"
              />
            )}
          </CloseFile>
        </span>
        <BarButton
          label={full ? "Exit full" : "Full screen"}
          active={full}
          onClick={onFull}
          slot={full ? "viewer-close" : "viewer-open"}
          className="ped-wide mx-0.5"
        >
          {full ? <Minimize2 {...ICON} size={17} /> : <Maximize2 {...ICON} size={17} />}
        </BarButton>
        <div className="ped-wide h-[44px]">
          <SaveKey store={store} onSave={onSave} onMore={() => onDialog("save")} />
        </div>
      </div>
    </div>
  );
}

/** Closes the file, and asks first when there is something to lose. */
function CloseFile({
  dirty,
  onClose,
  children,
}: {
  dirty: boolean;
  onClose: () => void;
  children: (open: boolean, press: () => void, ref: RefObject<HTMLButtonElement>) => ReactNode;
}) {
  return (
    <Pop
      label="Close this file"
      width={300}
      button={(open, toggle, ref) => children(open, () => (dirty ? toggle() : onClose()), ref)}
    >
      {(close) => (
        <div className="p-5">
          <p className="app-h2 !text-[22px]">Close without saving?</p>
          <p className="mt-2 text-[14px] leading-snug text-muted">Your changes are only in this browser.</p>
          <div className="mt-5 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={close}
              className={QUIET}
            >
              Keep editing
            </button>
            <button
              type="button"
              data-slot="file-close"
              onClick={() => {
                close();
                onClose();
              }}
              className="fb-btn !h-10"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </Pop>
  );
}

function NameBox({ store }: { store: EditorStore }) {
  const name = useEditor(store, (s) => s.name);
  const dirty = useEditor(store, (s) => s.view.dirty);
  const saved = useEditor(store, (s) => s.view.saved > 0);
  return (
    <label
      className="ped-name"
      title={name}
    >
      <span className="sr-only">File name</span>
      <input
        value={name}
        spellCheck={false}
        onChange={(event) => store.rename(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === "Escape") event.currentTarget.blur();
        }}
        className="h-[21px] w-full min-w-0 truncate border-0 bg-transparent p-0 text-[15px] font-medium leading-[21px] tracking-[-0.012em] outline-none focus-visible:outline-none"
      />
      <span aria-hidden className="flex items-center gap-1 whitespace-nowrap text-[12.5px] leading-4 text-faint">
        {dirty ? (
          "Edited, not saved"
        ) : saved ? (
          <>
            <Check size={12} strokeWidth={2.4} className="text-success" />
            Saved
          </>
        ) : (
          "No changes"
        )}
      </span>
    </label>
  );
}
