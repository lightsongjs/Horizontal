import {
  Maximize2,
  Columns2,
  PictureInPicture2,
  FolderInput,
  MessageCircle,
  ArrowLeft,
  ArrowRight,
  Crosshair,
  Clock,
  Copy,
  ArrowUp,
  Camera,
  OctagonAlert,
  CornerUpRight,
  CircleQuestionMark,
  Ellipsis,
  EllipsisVertical,
  Eye,
  EyeOff,
  LogOut,
  Moon,
  PanelLeft,
  RefreshCw,
  Settings,
  Share2,
  Square,
  SquareCheck,
  List,
  Bold,
  ListIndentIncrease,
  Table2,
  Link,
  Sun,
  Users,
  File,
  FileArchive,
  FileCode,
  FileText,
  Film,
  Image,
  Inbox,
  Music,
  Paperclip,
  Pencil,
  Bell,
  CalendarCheck,
  CalendarClock,
  CalendarRange,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleCheck,
  CornerDownRight,
  ExternalLink,
  GripVertical,
  LayoutGrid,
  LoaderCircle,
  NotepadText,
  Plus,
  RotateCw,
  Search,
  Settings2,
  Sparkles,
  Trash2,
  Undo2,
  TriangleAlert,
  User,
  X,
  Zap,
  Menu,
  Pin,
  PinOff,
  ListFilter,
  Star,
  Flag,
  Briefcase,
  House,
  Tag,
  FolderDown,
  Layers,
  Archive,
} from 'lucide-react'

/**
 * Vocabularul de iconițe al aplicației.
 *
 * Înainte erau glife și emoji puse direct în JSX (`★ ▤ ⊞ ⚡ ⚙ 🗑 📝 ◔ ⠿`). Trei
 * probleme, în ordinea gravității: emoji-ul se randează cu paleta sistemului,
 * deci nu se poate colora și arată altfel pe fiecare telefon; glifele
 * tipografice cad pe fonturi diferite, deci n-au grosime de linie comună; iar
 * împreună sunt primul semn că ecranul n-a fost desenat de nimeni.
 *
 * **De ce SVG inline și nu fontul Material Symbols.** Aplicația e un PWA
 * offline-first. Un font de iconițe luat de la Google ar da pătrate de tofu
 * exact când omul e în metrou — iar unul găzduit local ar intra în manifestul de
 * precache al service workerului, adică în contractul de update din `pwa.ts`.
 * `lucide-react` intră în bundle, se scutură la build (numai iconițele de mai
 * jos) și e desenat pe grilă de 24px cu o singură grosime de linie.
 *
 * Numele sunt ale rolului din aplicație, nu ale desenului: `urgent`, nu `zap`.
 * Așa se schimbă desenul o singură dată, aici.
 */
const ICONS = {
  add: Plus,
  arrowUp: ArrowUp,
  attachment: Paperclip,
  downloadAll: FolderDown,
  back: ArrowLeft,
  bell: Bell,
  close: X,
  /** Firul unui tichet (comentarii + pase) — rândul din foaia de telefon. */
  comment: MessageCircle,
  copy: Copy,
  collapse: ChevronDown,
  // Pastila „Încă N" din banda de valuri: deschide o listă.
  dropdown: ChevronDown,
  /** „Arată tot" sub descrierea pliată; întors (CSS) la „Restrânge". */
  showMore: ChevronDown,
  /** Rândul de fir din panou: derulează în jos, la Fir (pe telefon e `expand`). */
  toThread: ChevronDown,
  danger: TriangleAlert,
  delete: Trash2,
  /** Coșul de gunoi (rotița, foaia Coș): același desen ca ștergerea, alt rol. */
  trash: Trash2,
  restore: Undo2,
  /** Un val arhivat (H-17): în bandă cât îl consulți, în foaia „Valuri”. */
  archive: Archive,
  // Nume de ROL, nu de desen: „obstacle", nu „octagon". Desenul se schimbă
  // într-un singur loc. `danger` rămâne pentru avertismente generice.
  obstacle: OctagonAlert,
  bypass: CornerUpRight,
  dep: CornerDownRight,
  done: CircleCheck,
  drag: GripVertical,
  camera: Camera,
  edit: Pencil,
  expand: ChevronRight,
  popOut: Maximize2,
  /** Panoul dublu: „Deschide în panou nou” (antetul tichetului docat, bara laterală). */
  split: Columns2,
  newWindow: PictureInPicture2,
  external: ExternalLink,
  fileArchive: FileArchive,
  fileAudio: Music,
  fileCode: FileCode,
  fileDoc: FileText,
  fileImage: Image,
  fileVideo: Film,
  forward: ArrowRight,
  graph: Share2,
  help: CircleQuestionMark,
  hide: EyeOff,
  image: Image,
  // Proiectul Inbox (unde cade o captură fără proiect) — în locul bulinei de culoare.
  inbox: Inbox,
  logout: LogOut,
  members: Users,
  // „Cine ține tichetul", nu „echipa" — de-aia un singur om, nu `Users` (ăla e
  // `members`, lista de utilizatori). Folosit de tab-ul „Ale mele".
  people: User,
  refresh: RefreshCw,
  selectAll: SquareCheck,
  selector: Crosshair,
  selectNone: Square,
  show: Eye,
  sidebar: PanelLeft,
  fromTitle: Sparkles,
  list: CalendarRange,
  loading: LoaderCircle,
  notDone: Circle,
  projects: LayoutGrid,
  recurring: RotateCw,
  reminder: Bell,
  reminderTime: Clock,
  scratch: NotepadText,
  search: Search,
  settings: Settings2,
  // Rotița e a setărilor APLICAȚIEI (fundal, mărimea textului) — cea pe care o
  // caută cine nu vede bine. Proiectul ia glisoarele, ca în antetul unui
  // proiect să nu stea două rotițe identice una lângă alta.
  settingsApp: Settings,
  settingsProject: Settings2,
  check: Check,
  checkAll: CheckCheck,
  themeDark: Moon,
  themeLight: Sun,
  note: File,
  today: Star,
  overdue: Clock,
  tomorrow: CalendarClock,
  due: CalendarCheck,
  /** Ora unei scadențe (glisarea „Oră”): ceasul sistemului. */
  dueTime: Clock,
  urgent: Zap,
  // Foaia rapidă: trimite (rotund, accent) și „…” = formularul complet.
  send: ArrowUp,
  more: Ellipsis,
  // Mutarea unui tichet în alt proiect (foaia de tichet, formularul, ⋮ din listă).
  move: FolderInput,
  /** Meniul unui rând (⋮): acțiunile care nu încap pe bandă. */
  menu: EllipsisVertical,
  /** ☰ din antetul de telefon: deschide sertarul de navigare. */
  drawer: Menu,
  /** Fixarea: un pătrat în sertar (`pins.ts`) ȘI o sarcină fixată sus (`pinnedAt`, `pinned.ts`) — semnul din coada rândului și capul grupului „Fixate". */
  pin: Pin,
  unpin: PinOff,
  /** Un filtru salvat, și iconița lui implicită. */
  filter: ListFilter,
  // Restul setului din care se alege iconița unui filtru (`FILTER_ICONS`).
  star: Star,
  flag: Flag,
  work: Briefcase,
  home: House,
  tag: Tag,
  /** Valul (sprintul de livrare) — jetonul din rândul formularului. */
  wave: Layers,
  // Bara de formatare a descrierii (telefon) — roluri, nu desene.
  mdTask: SquareCheck,
  mdList: List,
  mdBold: Bold,
  mdIndent: ListIndentIncrease,
  /** Modul „× Valuri” din Teme: tichetele pe rânduri, valurile pe coloane. */
  waveGrid: Table2,
  /** O dependență, când o arătăm ca informație (avertismentul din „× Valuri”). */
  depLink: Link,
} as const

export type IconName = keyof typeof ICONS

interface Props {
  name: IconName
  /** Latura, în px. Implicit 18 — potrivit lângă un rând de text de 15px. */
  size?: number
  className?: string
  /** Pus doar când iconița e singura etichetă a controlului. */
  label?: string
}

/**
 * O iconiță. Moștenește `currentColor`, deci se colorează din CSS ca și textul
 * pe care îl însoțește.
 *
 * Grosimea de linie e fixată aici, nu lăsată pe implicitul librăriei: două
 * iconițe de grosimi diferite în același rând se văd imediat.
 */
export function Icon({ name, size = 18, className, label }: Props) {
  const Glyph = ICONS[name]
  return (
    <Glyph
      size={size}
      strokeWidth={1.75}
      className={className}
      aria-hidden={label ? undefined : true}
      aria-label={label}
      role={label ? 'img' : undefined}
      focusable="false"
    />
  )
}
