/* oxlint-disable eslint/no-restricted-imports -- The icon map is the one module that imports lucide-react. */
import { useSyncExternalStore, type ComponentType } from "react";
import {
  ActivityIcon as LucideActivity,
  AlarmClockIcon as LucideAlarmClock,
  AlarmClockCheck as LucideAlarmClockCheck,
  AlarmClockOffIcon as LucideAlarmClockOff,
  AlertTriangleIcon as LucideAlertTriangle,
  ArchiveIcon as LucideArchive,
  ArchiveX as LucideArchiveX,
  ArrowDownIcon as LucideArrowDown,
  ArrowDown01 as LucideArrowDown01,
  ArrowDownUp as LucideArrowDownUp,
  ArrowLeft as LucideArrowLeft,
  ArrowLeftRightIcon as LucideArrowLeftRight,
  ArrowRight as LucideArrowRight,
  ArrowRightLeftIcon as LucideArrowRightLeft,
  ArrowUp as LucideArrowUp,
  ArrowUpCircleIcon as LucideArrowUpCircle,
  ArrowUpLeftIcon as LucideArrowUpLeft,
  ArrowUpRight as LucideArrowUpRight,
  BatteryIcon as LucideBattery,
  BellRing as LucideBellRing,
  Blocks as LucideBlocks,
  BookOpenIcon as LucideBookOpen,
  BookmarkIcon as LucideBookmark,
  Bot as LucideBot,
  Box as LucideBox,
  BrainIcon as LucideBrain,
  BugIcon as LucideBug,
  BuildingIcon as LucideBuilding,
  CalendarIcon as LucideCalendar,
  CalendarArrowDownIcon as LucideCalendarArrowDown,
  CalendarArrowUpIcon as LucideCalendarArrowUp,
  CalendarClock as LucideCalendarClock,
  Camera as LucideCamera,
  ChartNoAxesColumnIcon as LucideChartNoAxesColumn,
  Check as LucideCheck,
  CheckCircle2Icon as LucideCheckCircle2,
  ChevronDown as LucideChevronDown,
  ChevronLeft as LucideChevronLeft,
  ChevronRight as LucideChevronRight,
  ChevronUpIcon as LucideChevronUp,
  ChevronsLeftRightEllipsisIcon as LucideChevronsLeftRightEllipsis,
  ChevronsUpDownIcon as LucideChevronsUpDown,
  CircleIcon as LucideCircle,
  CircleAlert as LucideCircleAlert,
  CircleArrowUpIcon as LucideCircleArrowUp,
  CircleCheck as LucideCircleCheck,
  CircleDashedIcon as LucideCircleDashed,
  CircleDotIcon as LucideCircleDot,
  CircleDotDashedIcon as LucideCircleDotDashed,
  CircleSlashIcon as LucideCircleSlash,
  CircleStopIcon as LucideCircleStop,
  CircleXIcon as LucideCircleX,
  ClockIcon as LucideClock,
  Clock3Icon as LucideClock3,
  CloudIcon as LucideCloud,
  CloudDownloadIcon as LucideCloudDownload,
  CloudUploadIcon as LucideCloudUpload,
  CodeIcon as LucideCode,
  Code2Icon as LucideCode2,
  Columns2Icon as LucideColumns2,
  Copy as LucideCopy,
  CornerDownRight as LucideCornerDownRight,
  CornerLeftUpIcon as LucideCornerLeftUp,
  CpuIcon as LucideCpu,
  DatabaseIcon as LucideDatabase,
  DownloadIcon as LucideDownload,
  EllipsisIcon as LucideEllipsis,
  EraserIcon as LucideEraser,
  ExternalLink as LucideExternalLink,
  EyeIcon as LucideEye,
  EyeOffIcon as LucideEyeOff,
  FileIcon as LucideFile,
  FileCode2Icon as LucideFileCode2,
  FileDiff as LucideFileDiff,
  FileJsonIcon as LucideFileJson,
  FileSearchIcon as LucideFileSearch,
  FileSpreadsheetIcon as LucideFileSpreadsheet,
  FileText as LucideFileText,
  Files as LucideFiles,
  FilmIcon as LucideFilm,
  FlaskConicalIcon as LucideFlaskConical,
  FlaskConicalOffIcon as LucideFlaskConicalOff,
  FolderIcon as LucideFolder,
  FolderClosedIcon as LucideFolderClosed,
  FolderCodeIcon as LucideFolderCode,
  FolderGitIcon as LucideFolderGit,
  FolderGit2Icon as LucideFolderGit2,
  FolderOpenIcon as LucideFolderOpen,
  FolderPlusIcon as LucideFolderPlus,
  FolderTree as LucideFolderTree,
  Footprints as LucideFootprints,
  GaugeIcon as LucideGauge,
  GitBranchIcon as LucideGitBranch,
  GitBranchPlusIcon as LucideGitBranchPlus,
  GitCommitIcon as LucideGitCommit,
  GitCommitHorizontalIcon as LucideGitCommitHorizontal,
  GitForkIcon as LucideGitFork,
  GitMergeIcon as LucideGitMerge,
  GitPullRequestArrowIcon as LucideGitPullRequestArrow,
  GitPullRequestClosedIcon as LucideGitPullRequestClosed,
  GitPullRequestDraftIcon as LucideGitPullRequestDraft,
  Globe as LucideGlobe,
  Globe2 as LucideGlobe2,
  GripVerticalIcon as LucideGripVertical,
  HammerIcon as LucideHammer,
  HardDriveIcon as LucideHardDrive,
  History as LucideHistory,
  Home as LucideHome,
  ImageIcon as LucideImage,
  Inbox as LucideInbox,
  InfoIcon as LucideInfo,
  KeyRound as LucideKeyRound,
  Keyboard as LucideKeyboard,
  LaptopIcon as LucideLaptop,
  LayersIcon as LucideLayers,
  Layers3 as LucideLayers3,
  LightbulbIcon as LucideLightbulb,
  LinkIcon as LucideLink,
  Link2 as LucideLink2,
  ListChecksIcon as LucideListChecks,
  ListFilter as LucideListFilter,
  ListTodo as LucideListTodo,
  ListTreeIcon as LucideListTree,
  LoaderCircleIcon as LucideLoaderCircle,
  LockIcon as LucideLock,
  LogInIcon as LucideLogIn,
  MailIcon as LucideMail,
  Maximize as LucideMaximize,
  Maximize2Icon as LucideMaximize2,
  MemoryStickIcon as LucideMemoryStick,
  MessageCircle as LucideMessageCircle,
  MessageCircleQuestion as LucideMessageCircleQuestion,
  MessageSquare as LucideMessageSquare,
  MessageSquareDashedIcon as LucideMessageSquareDashed,
  MessageSquareOffIcon as LucideMessageSquareOff,
  MessageSquareTextIcon as LucideMessageSquareText,
  MessageSquareWarningIcon as LucideMessageSquareWarning,
  MessagesSquare as LucideMessagesSquare,
  Minimize2Icon as LucideMinimize2,
  Minus as LucideMinus,
  MonitorIcon as LucideMonitor,
  MoonIcon as LucideMoon,
  MoreHorizontal as LucideMoreHorizontal,
  MoreVertical as LucideMoreVertical,
  MousePointer2 as LucideMousePointer2,
  MousePointerClick as LucideMousePointerClick,
  OctagonAlertIcon as LucideOctagonAlert,
  PackageIcon as LucidePackage,
  PackagePlusIcon as LucidePackagePlus,
  PaintbrushIcon as LucidePaintbrush,
  PaletteIcon as LucidePalette,
  PanelBottomIcon as LucidePanelBottom,
  PanelRightIcon as LucidePanelRight,
  PanelRightOpen as LucidePanelRightOpen,
  PanelsTopLeftIcon as LucidePanelsTopLeft,
  PaperclipIcon as LucidePaperclip,
  PauseIcon as LucidePause,
  PenLine as LucidePenLine,
  PencilIcon as LucidePencil,
  PencilRulerIcon as LucidePencilRuler,
  PictureInPicture2 as LucidePictureInPicture2,
  PilcrowIcon as LucidePilcrow,
  PinIcon as LucidePin,
  PinOffIcon as LucidePinOff,
  Play as LucidePlay,
  Plug2Icon as LucidePlug2,
  Plus as LucidePlus,
  Power as LucidePower,
  PresentationIcon as LucidePresentation,
  QrCodeIcon as LucideQrCode,
  QuoteIcon as LucideQuote,
  RadioTower as LucideRadioTower,
  Redo2Icon as LucideRedo2,
  RefreshCwIcon as LucideRefreshCw,
  Reply as LucideReply,
  RotateCcw as LucideRotateCcw,
  RotateCwIcon as LucideRotateCw,
  RouteIcon as LucideRoute,
  Rows3Icon as LucideRows3,
  ScaleIcon as LucideScale,
  ScanIcon as LucideScan,
  SearchIcon as LucideSearch,
  SendIcon as LucideSend,
  Server as LucideServer,
  SettingsIcon as LucideSettings,
  Settings2Icon as LucideSettings2,
  ShieldIcon as LucideShield,
  ShieldCheckIcon as LucideShieldCheck,
  ShieldOffIcon as LucideShieldOff,
  ShieldQuestionIcon as LucideShieldQuestion,
  SlidersHorizontal as LucideSlidersHorizontal,
  Smartphone as LucideSmartphone,
  SmilePlusIcon as LucideSmilePlus,
  Square as LucideSquare,
  SquareArrowOutUpRightIcon as LucideSquareArrowOutUpRight,
  SquareMenuIcon as LucideSquareMenu,
  SquarePenIcon as LucideSquarePen,
  SquareSplitHorizontal as LucideSquareSplitHorizontal,
  SquareSplitVertical as LucideSquareSplitVertical,
  StarIcon as LucideStar,
  SunIcon as LucideSun,
  TagIcon as LucideTag,
  TargetIcon as LucideTarget,
  TerminalIcon as LucideTerminal,
  TerminalSquare as LucideTerminalSquare,
  TextIcon as LucideText,
  TextSearchIcon as LucideTextSearch,
  TextWrapIcon as LucideTextWrap,
  TicketIcon as LucideTicket,
  Trash2 as LucideTrash2,
  TrendingDownIcon as LucideTrendingDown,
  TrendingUpIcon as LucideTrendingUp,
  TriangleAlertIcon as LucideTriangleAlert,
  Type as LucideType,
  Undo2 as LucideUndo2,
  Unlink2 as LucideUnlink2,
  UnplugIcon as LucideUnplug,
  UploadIcon as LucideUpload,
  UserIcon as LucideUser,
  UserCheckIcon as LucideUserCheck,
  UserLockIcon as LucideUserLock,
  UserPlusIcon as LucideUserPlus,
  UserRoundIcon as LucideUserRound,
  UserRoundXIcon as LucideUserRoundX,
  UsersIcon as LucideUsers,
  WifiOffIcon as LucideWifiOff,
  WorkflowIcon as LucideWorkflow,
  WrapTextIcon as LucideWrapText,
  WrenchIcon as LucideWrench,
  X as LucideX,
  XCircleIcon as LucideXCircle,
  ZapIcon as LucideZap,
  type LucideIcon,
  type LucideProps,
} from "lucide-react";

// Icons not listed below still resolve, unthemed.
export * from "lucide-react";
export type { LucideIcon, LucideProps };

export type IconName =
  | "Activity"
  | "AlarmClock"
  | "AlarmClockCheck"
  | "AlarmClockOff"
  | "AlertTriangle"
  | "Archive"
  | "ArchiveX"
  | "ArrowDown"
  | "ArrowDown01"
  | "ArrowDownUp"
  | "ArrowLeft"
  | "ArrowLeftRight"
  | "ArrowRight"
  | "ArrowRightLeft"
  | "ArrowUp"
  | "ArrowUpCircle"
  | "ArrowUpLeft"
  | "ArrowUpRight"
  | "Battery"
  | "BellRing"
  | "Blocks"
  | "BookOpen"
  | "Bookmark"
  | "Bot"
  | "Box"
  | "Brain"
  | "Bug"
  | "Building"
  | "Calendar"
  | "CalendarArrowDown"
  | "CalendarArrowUp"
  | "CalendarClock"
  | "Camera"
  | "ChartNoAxesColumn"
  | "Check"
  | "CheckCircle2"
  | "ChevronDown"
  | "ChevronLeft"
  | "ChevronRight"
  | "ChevronUp"
  | "ChevronsLeftRightEllipsis"
  | "ChevronsUpDown"
  | "Circle"
  | "CircleAlert"
  | "CircleArrowUp"
  | "CircleCheck"
  | "CircleDashed"
  | "CircleDot"
  | "CircleDotDashed"
  | "CircleSlash"
  | "CircleStop"
  | "CircleX"
  | "Clock"
  | "Clock3"
  | "Cloud"
  | "CloudDownload"
  | "CloudUpload"
  | "Code"
  | "Code2"
  | "Columns2"
  | "Copy"
  | "CornerDownRight"
  | "CornerLeftUp"
  | "Cpu"
  | "Database"
  | "Download"
  | "Ellipsis"
  | "Eraser"
  | "ExternalLink"
  | "Eye"
  | "EyeOff"
  | "File"
  | "FileCode2"
  | "FileDiff"
  | "FileJson"
  | "FileSearch"
  | "FileSpreadsheet"
  | "FileText"
  | "Files"
  | "Film"
  | "FlaskConical"
  | "FlaskConicalOff"
  | "Folder"
  | "FolderClosed"
  | "FolderCode"
  | "FolderGit"
  | "FolderGit2"
  | "FolderOpen"
  | "FolderPlus"
  | "FolderTree"
  | "Footprints"
  | "Gauge"
  | "GitBranch"
  | "GitBranchPlus"
  | "GitCommit"
  | "GitCommitHorizontal"
  | "GitFork"
  | "GitMerge"
  | "GitPullRequestArrow"
  | "GitPullRequestClosed"
  | "GitPullRequestDraft"
  | "Globe"
  | "Globe2"
  | "GripVertical"
  | "Hammer"
  | "HardDrive"
  | "History"
  | "Home"
  | "Image"
  | "Inbox"
  | "Info"
  | "KeyRound"
  | "Keyboard"
  | "Laptop"
  | "Layers"
  | "Layers3"
  | "Lightbulb"
  | "Link"
  | "Link2"
  | "ListChecks"
  | "ListFilter"
  | "ListTodo"
  | "ListTree"
  | "LoaderCircle"
  | "Lock"
  | "LogIn"
  | "Mail"
  | "Maximize"
  | "Maximize2"
  | "MemoryStick"
  | "MessageCircle"
  | "MessageCircleQuestion"
  | "MessageSquare"
  | "MessageSquareDashed"
  | "MessageSquareOff"
  | "MessageSquareText"
  | "MessageSquareWarning"
  | "MessagesSquare"
  | "Minimize2"
  | "Minus"
  | "Monitor"
  | "Moon"
  | "MoreHorizontal"
  | "MoreVertical"
  | "MousePointer2"
  | "MousePointerClick"
  | "OctagonAlert"
  | "Package"
  | "PackagePlus"
  | "Paintbrush"
  | "Palette"
  | "PanelBottom"
  | "PanelRight"
  | "PanelRightOpen"
  | "PanelsTopLeft"
  | "Paperclip"
  | "Pause"
  | "PenLine"
  | "Pencil"
  | "PencilRuler"
  | "PictureInPicture2"
  | "Pilcrow"
  | "Pin"
  | "PinOff"
  | "Play"
  | "Plug2"
  | "Plus"
  | "Power"
  | "Presentation"
  | "QrCode"
  | "Quote"
  | "RadioTower"
  | "Redo2"
  | "RefreshCw"
  | "Reply"
  | "RotateCcw"
  | "RotateCw"
  | "Route"
  | "Rows3"
  | "Scale"
  | "Scan"
  | "Search"
  | "Send"
  | "Server"
  | "Settings"
  | "Settings2"
  | "Shield"
  | "ShieldCheck"
  | "ShieldOff"
  | "ShieldQuestion"
  | "SlidersHorizontal"
  | "Smartphone"
  | "SmilePlus"
  | "Square"
  | "SquareArrowOutUpRight"
  | "SquareMenu"
  | "SquarePen"
  | "SquareSplitHorizontal"
  | "SquareSplitVertical"
  | "Star"
  | "Sun"
  | "Tag"
  | "Target"
  | "Terminal"
  | "TerminalSquare"
  | "Text"
  | "TextSearch"
  | "TextWrap"
  | "Ticket"
  | "Trash2"
  | "TrendingDown"
  | "TrendingUp"
  | "TriangleAlert"
  | "Type"
  | "Undo2"
  | "Unlink2"
  | "Unplug"
  | "Upload"
  | "User"
  | "UserCheck"
  | "UserLock"
  | "UserPlus"
  | "UserRound"
  | "UserRoundX"
  | "Users"
  | "WifiOff"
  | "Workflow"
  | "WrapText"
  | "Wrench"
  | "X"
  | "XCircle"
  | "Zap";
export type IconOverrides = Readonly<Partial<Record<IconName, ComponentType<LucideProps>>>>;

const NO_OVERRIDES: IconOverrides = {};
const listeners = new Set<() => void>();
const themeIconOverrides = new Map<string, IconOverrides>();
let overrides = NO_OVERRIDES;
let activeThemeId: string | null = null;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getOverrides(): IconOverrides {
  return overrides;
}

export function setIconOverrides(next: IconOverrides | undefined): void {
  const value = next ?? NO_OVERRIDES;
  if (value === overrides) return;
  overrides = value;
  for (const listener of listeners) listener();
}

export function registerThemeIcons(themeId: string, next: IconOverrides | undefined): void {
  if (next) themeIconOverrides.set(themeId, next);
  else themeIconOverrides.delete(themeId);
  if (themeId === activeThemeId) setIconOverrides(next);
}

let iconThemeGate = (themeId: string | null): string | null => themeId;

export function setThemeIconGate(gate: (themeId: string | null) => string | null): void {
  iconThemeGate = gate;
}

export function applyThemeIcons(themeId: string | null): void {
  activeThemeId = iconThemeGate(themeId);
  setIconOverrides(activeThemeId === null ? undefined : themeIconOverrides.get(activeThemeId));
}

// React 19 passes ref as a prop, so a plain component stands in for lucide's forwardRef ones
// and nothing calls into React while this module loads.
function themeable(name: IconName, Default: LucideIcon): LucideIcon {
  function ThemeableIcon(props: LucideProps) {
    const Component = useSyncExternalStore(subscribe, getOverrides, getOverrides)[name] ?? Default;
    return <Component {...props} />;
  }
  ThemeableIcon.displayName = Default.displayName;
  return ThemeableIcon as unknown as LucideIcon;
}

export const ActivityIcon = /* @__PURE__ */ themeable("Activity", LucideActivity);
export const AlarmClockIcon = /* @__PURE__ */ themeable("AlarmClock", LucideAlarmClock);
export const AlarmClockCheck = /* @__PURE__ */ themeable("AlarmClockCheck", LucideAlarmClockCheck);
export const AlarmClockOffIcon = /* @__PURE__ */ themeable("AlarmClockOff", LucideAlarmClockOff);
export const AlertTriangleIcon = /* @__PURE__ */ themeable("AlertTriangle", LucideAlertTriangle);
export const ArchiveIcon = /* @__PURE__ */ themeable("Archive", LucideArchive);
export const ArchiveX = /* @__PURE__ */ themeable("ArchiveX", LucideArchiveX);
export const ArrowDownIcon = /* @__PURE__ */ themeable("ArrowDown", LucideArrowDown);
export const ArrowDown01 = /* @__PURE__ */ themeable("ArrowDown01", LucideArrowDown01);
export const ArrowDownUp = /* @__PURE__ */ themeable("ArrowDownUp", LucideArrowDownUp);
export const ArrowDownUpIcon = /* @__PURE__ */ themeable("ArrowDownUp", LucideArrowDownUp);
export const ArrowLeft = /* @__PURE__ */ themeable("ArrowLeft", LucideArrowLeft);
export const ArrowLeftIcon = /* @__PURE__ */ themeable("ArrowLeft", LucideArrowLeft);
export const ArrowLeftRightIcon = /* @__PURE__ */ themeable("ArrowLeftRight", LucideArrowLeftRight);
export const ArrowRight = /* @__PURE__ */ themeable("ArrowRight", LucideArrowRight);
export const ArrowRightIcon = /* @__PURE__ */ themeable("ArrowRight", LucideArrowRight);
export const ArrowRightLeftIcon = /* @__PURE__ */ themeable("ArrowRightLeft", LucideArrowRightLeft);
export const ArrowUp = /* @__PURE__ */ themeable("ArrowUp", LucideArrowUp);
export const ArrowUpIcon = /* @__PURE__ */ themeable("ArrowUp", LucideArrowUp);
export const ArrowUpCircleIcon = /* @__PURE__ */ themeable("ArrowUpCircle", LucideArrowUpCircle);
export const ArrowUpLeftIcon = /* @__PURE__ */ themeable("ArrowUpLeft", LucideArrowUpLeft);
export const ArrowUpRight = /* @__PURE__ */ themeable("ArrowUpRight", LucideArrowUpRight);
export const ArrowUpRightIcon = /* @__PURE__ */ themeable("ArrowUpRight", LucideArrowUpRight);
export const BatteryIcon = /* @__PURE__ */ themeable("Battery", LucideBattery);
export const BellRing = /* @__PURE__ */ themeable("BellRing", LucideBellRing);
export const Blocks = /* @__PURE__ */ themeable("Blocks", LucideBlocks);
export const BlocksIcon = /* @__PURE__ */ themeable("Blocks", LucideBlocks);
export const BookOpenIcon = /* @__PURE__ */ themeable("BookOpen", LucideBookOpen);
export const BookmarkIcon = /* @__PURE__ */ themeable("Bookmark", LucideBookmark);
export const Bot = /* @__PURE__ */ themeable("Bot", LucideBot);
export const BotIcon = /* @__PURE__ */ themeable("Bot", LucideBot);
export const Box = /* @__PURE__ */ themeable("Box", LucideBox);
export const BrainIcon = /* @__PURE__ */ themeable("Brain", LucideBrain);
export const BugIcon = /* @__PURE__ */ themeable("Bug", LucideBug);
export const BuildingIcon = /* @__PURE__ */ themeable("Building", LucideBuilding);
export const CalendarIcon = /* @__PURE__ */ themeable("Calendar", LucideCalendar);
export const CalendarArrowDownIcon = /* @__PURE__ */ themeable(
  "CalendarArrowDown",
  LucideCalendarArrowDown,
);
export const CalendarArrowUpIcon = /* @__PURE__ */ themeable(
  "CalendarArrowUp",
  LucideCalendarArrowUp,
);
export const CalendarClock = /* @__PURE__ */ themeable("CalendarClock", LucideCalendarClock);
export const CalendarClockIcon = /* @__PURE__ */ themeable("CalendarClock", LucideCalendarClock);
export const Camera = /* @__PURE__ */ themeable("Camera", LucideCamera);
export const ChartNoAxesColumnIcon = /* @__PURE__ */ themeable(
  "ChartNoAxesColumn",
  LucideChartNoAxesColumn,
);
export const Check = /* @__PURE__ */ themeable("Check", LucideCheck);
export const CheckIcon = /* @__PURE__ */ themeable("Check", LucideCheck);
export const CheckCircle2Icon = /* @__PURE__ */ themeable("CheckCircle2", LucideCheckCircle2);
export const ChevronDown = /* @__PURE__ */ themeable("ChevronDown", LucideChevronDown);
export const ChevronDownIcon = /* @__PURE__ */ themeable("ChevronDown", LucideChevronDown);
export const ChevronLeft = /* @__PURE__ */ themeable("ChevronLeft", LucideChevronLeft);
export const ChevronLeftIcon = /* @__PURE__ */ themeable("ChevronLeft", LucideChevronLeft);
export const ChevronRight = /* @__PURE__ */ themeable("ChevronRight", LucideChevronRight);
export const ChevronRightIcon = /* @__PURE__ */ themeable("ChevronRight", LucideChevronRight);
export const ChevronUpIcon = /* @__PURE__ */ themeable("ChevronUp", LucideChevronUp);
export const ChevronsLeftRightEllipsisIcon = /* @__PURE__ */ themeable(
  "ChevronsLeftRightEllipsis",
  LucideChevronsLeftRightEllipsis,
);
export const ChevronsUpDownIcon = /* @__PURE__ */ themeable("ChevronsUpDown", LucideChevronsUpDown);
export const CircleIcon = /* @__PURE__ */ themeable("Circle", LucideCircle);
export const CircleAlert = /* @__PURE__ */ themeable("CircleAlert", LucideCircleAlert);
export const CircleAlertIcon = /* @__PURE__ */ themeable("CircleAlert", LucideCircleAlert);
export const CircleArrowUpIcon = /* @__PURE__ */ themeable("CircleArrowUp", LucideCircleArrowUp);
export const CircleCheck = /* @__PURE__ */ themeable("CircleCheck", LucideCircleCheck);
export const CircleCheckIcon = /* @__PURE__ */ themeable("CircleCheck", LucideCircleCheck);
export const CircleDashedIcon = /* @__PURE__ */ themeable("CircleDashed", LucideCircleDashed);
export const CircleDotIcon = /* @__PURE__ */ themeable("CircleDot", LucideCircleDot);
export const CircleDotDashedIcon = /* @__PURE__ */ themeable(
  "CircleDotDashed",
  LucideCircleDotDashed,
);
export const CircleSlashIcon = /* @__PURE__ */ themeable("CircleSlash", LucideCircleSlash);
export const CircleStopIcon = /* @__PURE__ */ themeable("CircleStop", LucideCircleStop);
export const CircleXIcon = /* @__PURE__ */ themeable("CircleX", LucideCircleX);
export const ClockIcon = /* @__PURE__ */ themeable("Clock", LucideClock);
export const Clock3Icon = /* @__PURE__ */ themeable("Clock3", LucideClock3);
export const CloudIcon = /* @__PURE__ */ themeable("Cloud", LucideCloud);
export const CloudDownloadIcon = /* @__PURE__ */ themeable("CloudDownload", LucideCloudDownload);
export const CloudUploadIcon = /* @__PURE__ */ themeable("CloudUpload", LucideCloudUpload);
export const CodeIcon = /* @__PURE__ */ themeable("Code", LucideCode);
export const Code2Icon = /* @__PURE__ */ themeable("Code2", LucideCode2);
export const Columns2Icon = /* @__PURE__ */ themeable("Columns2", LucideColumns2);
export const Copy = /* @__PURE__ */ themeable("Copy", LucideCopy);
export const CopyIcon = /* @__PURE__ */ themeable("Copy", LucideCopy);
export const CornerDownRight = /* @__PURE__ */ themeable("CornerDownRight", LucideCornerDownRight);
export const CornerLeftUpIcon = /* @__PURE__ */ themeable("CornerLeftUp", LucideCornerLeftUp);
export const CpuIcon = /* @__PURE__ */ themeable("Cpu", LucideCpu);
export const DatabaseIcon = /* @__PURE__ */ themeable("Database", LucideDatabase);
export const DownloadIcon = /* @__PURE__ */ themeable("Download", LucideDownload);
export const EllipsisIcon = /* @__PURE__ */ themeable("Ellipsis", LucideEllipsis);
export const EraserIcon = /* @__PURE__ */ themeable("Eraser", LucideEraser);
export const ExternalLink = /* @__PURE__ */ themeable("ExternalLink", LucideExternalLink);
export const ExternalLinkIcon = /* @__PURE__ */ themeable("ExternalLink", LucideExternalLink);
export const EyeIcon = /* @__PURE__ */ themeable("Eye", LucideEye);
export const EyeOffIcon = /* @__PURE__ */ themeable("EyeOff", LucideEyeOff);
export const FileIcon = /* @__PURE__ */ themeable("File", LucideFile);
export const FileCode2Icon = /* @__PURE__ */ themeable("FileCode2", LucideFileCode2);
export const FileDiff = /* @__PURE__ */ themeable("FileDiff", LucideFileDiff);
export const FileDiffIcon = /* @__PURE__ */ themeable("FileDiff", LucideFileDiff);
export const FileJsonIcon = /* @__PURE__ */ themeable("FileJson", LucideFileJson);
export const FileSearchIcon = /* @__PURE__ */ themeable("FileSearch", LucideFileSearch);
export const FileSpreadsheetIcon = /* @__PURE__ */ themeable(
  "FileSpreadsheet",
  LucideFileSpreadsheet,
);
export const FileText = /* @__PURE__ */ themeable("FileText", LucideFileText);
export const FileTextIcon = /* @__PURE__ */ themeable("FileText", LucideFileText);
export const Files = /* @__PURE__ */ themeable("Files", LucideFiles);
export const FilmIcon = /* @__PURE__ */ themeable("Film", LucideFilm);
export const FlaskConicalIcon = /* @__PURE__ */ themeable("FlaskConical", LucideFlaskConical);
export const FlaskConicalOffIcon = /* @__PURE__ */ themeable(
  "FlaskConicalOff",
  LucideFlaskConicalOff,
);
export const FolderIcon = /* @__PURE__ */ themeable("Folder", LucideFolder);
export const FolderClosedIcon = /* @__PURE__ */ themeable("FolderClosed", LucideFolderClosed);
export const FolderCodeIcon = /* @__PURE__ */ themeable("FolderCode", LucideFolderCode);
export const FolderGitIcon = /* @__PURE__ */ themeable("FolderGit", LucideFolderGit);
export const FolderGit2Icon = /* @__PURE__ */ themeable("FolderGit2", LucideFolderGit2);
export const FolderOpenIcon = /* @__PURE__ */ themeable("FolderOpen", LucideFolderOpen);
export const FolderPlusIcon = /* @__PURE__ */ themeable("FolderPlus", LucideFolderPlus);
export const FolderTree = /* @__PURE__ */ themeable("FolderTree", LucideFolderTree);
export const FolderTreeIcon = /* @__PURE__ */ themeable("FolderTree", LucideFolderTree);
export const Footprints = /* @__PURE__ */ themeable("Footprints", LucideFootprints);
export const GaugeIcon = /* @__PURE__ */ themeable("Gauge", LucideGauge);
export const GitBranchIcon = /* @__PURE__ */ themeable("GitBranch", LucideGitBranch);
export const GitBranchPlusIcon = /* @__PURE__ */ themeable("GitBranchPlus", LucideGitBranchPlus);
export const GitCommitIcon = /* @__PURE__ */ themeable("GitCommit", LucideGitCommit);
export const GitCommitHorizontalIcon = /* @__PURE__ */ themeable(
  "GitCommitHorizontal",
  LucideGitCommitHorizontal,
);
export const GitForkIcon = /* @__PURE__ */ themeable("GitFork", LucideGitFork);
export const GitMergeIcon = /* @__PURE__ */ themeable("GitMerge", LucideGitMerge);
export const GitPullRequestArrowIcon = /* @__PURE__ */ themeable(
  "GitPullRequestArrow",
  LucideGitPullRequestArrow,
);
export const GitPullRequestClosedIcon = /* @__PURE__ */ themeable(
  "GitPullRequestClosed",
  LucideGitPullRequestClosed,
);
export const GitPullRequestDraftIcon = /* @__PURE__ */ themeable(
  "GitPullRequestDraft",
  LucideGitPullRequestDraft,
);
export const Globe = /* @__PURE__ */ themeable("Globe", LucideGlobe);
export const GlobeIcon = /* @__PURE__ */ themeable("Globe", LucideGlobe);
export const Globe2 = /* @__PURE__ */ themeable("Globe2", LucideGlobe2);
export const GripVerticalIcon = /* @__PURE__ */ themeable("GripVertical", LucideGripVertical);
export const HammerIcon = /* @__PURE__ */ themeable("Hammer", LucideHammer);
export const HardDriveIcon = /* @__PURE__ */ themeable("HardDrive", LucideHardDrive);
export const History = /* @__PURE__ */ themeable("History", LucideHistory);
export const HistoryIcon = /* @__PURE__ */ themeable("History", LucideHistory);
export const Home = /* @__PURE__ */ themeable("Home", LucideHome);
export const ImageIcon = /* @__PURE__ */ themeable("Image", LucideImage);
export const Inbox = /* @__PURE__ */ themeable("Inbox", LucideInbox);
export const InboxIcon = /* @__PURE__ */ themeable("Inbox", LucideInbox);
export const InfoIcon = /* @__PURE__ */ themeable("Info", LucideInfo);
export const KeyRound = /* @__PURE__ */ themeable("KeyRound", LucideKeyRound);
export const KeyRoundIcon = /* @__PURE__ */ themeable("KeyRound", LucideKeyRound);
export const Keyboard = /* @__PURE__ */ themeable("Keyboard", LucideKeyboard);
export const KeyboardIcon = /* @__PURE__ */ themeable("Keyboard", LucideKeyboard);
export const LaptopIcon = /* @__PURE__ */ themeable("Laptop", LucideLaptop);
export const LayersIcon = /* @__PURE__ */ themeable("Layers", LucideLayers);
export const Layers3 = /* @__PURE__ */ themeable("Layers3", LucideLayers3);
export const LightbulbIcon = /* @__PURE__ */ themeable("Lightbulb", LucideLightbulb);
export const LinkIcon = /* @__PURE__ */ themeable("Link", LucideLink);
export const Link2 = /* @__PURE__ */ themeable("Link2", LucideLink2);
export const Link2Icon = /* @__PURE__ */ themeable("Link2", LucideLink2);
export const ListChecksIcon = /* @__PURE__ */ themeable("ListChecks", LucideListChecks);
export const ListFilter = /* @__PURE__ */ themeable("ListFilter", LucideListFilter);
export const ListFilterIcon = /* @__PURE__ */ themeable("ListFilter", LucideListFilter);
export const ListTodo = /* @__PURE__ */ themeable("ListTodo", LucideListTodo);
export const ListTodoIcon = /* @__PURE__ */ themeable("ListTodo", LucideListTodo);
export const ListTreeIcon = /* @__PURE__ */ themeable("ListTree", LucideListTree);
export const LoaderCircleIcon = /* @__PURE__ */ themeable("LoaderCircle", LucideLoaderCircle);
export const LockIcon = /* @__PURE__ */ themeable("Lock", LucideLock);
export const LogInIcon = /* @__PURE__ */ themeable("LogIn", LucideLogIn);
export const MailIcon = /* @__PURE__ */ themeable("Mail", LucideMail);
export const Maximize = /* @__PURE__ */ themeable("Maximize", LucideMaximize);
export const MaximizeIcon = /* @__PURE__ */ themeable("Maximize", LucideMaximize);
export const Maximize2Icon = /* @__PURE__ */ themeable("Maximize2", LucideMaximize2);
export const MemoryStickIcon = /* @__PURE__ */ themeable("MemoryStick", LucideMemoryStick);
export const MessageCircle = /* @__PURE__ */ themeable("MessageCircle", LucideMessageCircle);
export const MessageCircleIcon = /* @__PURE__ */ themeable("MessageCircle", LucideMessageCircle);
export const MessageCircleQuestion = /* @__PURE__ */ themeable(
  "MessageCircleQuestion",
  LucideMessageCircleQuestion,
);
export const MessageCircleQuestionIcon = /* @__PURE__ */ themeable(
  "MessageCircleQuestion",
  LucideMessageCircleQuestion,
);
export const MessageSquare = /* @__PURE__ */ themeable("MessageSquare", LucideMessageSquare);
export const MessageSquareIcon = /* @__PURE__ */ themeable("MessageSquare", LucideMessageSquare);
export const MessageSquareDashedIcon = /* @__PURE__ */ themeable(
  "MessageSquareDashed",
  LucideMessageSquareDashed,
);
export const MessageSquareOffIcon = /* @__PURE__ */ themeable(
  "MessageSquareOff",
  LucideMessageSquareOff,
);
export const MessageSquareTextIcon = /* @__PURE__ */ themeable(
  "MessageSquareText",
  LucideMessageSquareText,
);
export const MessageSquareWarningIcon = /* @__PURE__ */ themeable(
  "MessageSquareWarning",
  LucideMessageSquareWarning,
);
export const MessagesSquare = /* @__PURE__ */ themeable("MessagesSquare", LucideMessagesSquare);
export const MessagesSquareIcon = /* @__PURE__ */ themeable("MessagesSquare", LucideMessagesSquare);
export const Minimize2Icon = /* @__PURE__ */ themeable("Minimize2", LucideMinimize2);
export const Minus = /* @__PURE__ */ themeable("Minus", LucideMinus);
export const MinusIcon = /* @__PURE__ */ themeable("Minus", LucideMinus);
export const MonitorIcon = /* @__PURE__ */ themeable("Monitor", LucideMonitor);
export const MoonIcon = /* @__PURE__ */ themeable("Moon", LucideMoon);
export const MoreHorizontal = /* @__PURE__ */ themeable("MoreHorizontal", LucideMoreHorizontal);
export const MoreHorizontalIcon = /* @__PURE__ */ themeable("MoreHorizontal", LucideMoreHorizontal);
export const MoreVertical = /* @__PURE__ */ themeable("MoreVertical", LucideMoreVertical);
export const MousePointer2 = /* @__PURE__ */ themeable("MousePointer2", LucideMousePointer2);
export const MousePointer2Icon = /* @__PURE__ */ themeable("MousePointer2", LucideMousePointer2);
export const MousePointerClick = /* @__PURE__ */ themeable(
  "MousePointerClick",
  LucideMousePointerClick,
);
export const MousePointerClickIcon = /* @__PURE__ */ themeable(
  "MousePointerClick",
  LucideMousePointerClick,
);
export const OctagonAlertIcon = /* @__PURE__ */ themeable("OctagonAlert", LucideOctagonAlert);
export const PackageIcon = /* @__PURE__ */ themeable("Package", LucidePackage);
export const PackagePlusIcon = /* @__PURE__ */ themeable("PackagePlus", LucidePackagePlus);
export const PaintbrushIcon = /* @__PURE__ */ themeable("Paintbrush", LucidePaintbrush);
export const PaletteIcon = /* @__PURE__ */ themeable("Palette", LucidePalette);
export const PanelBottomIcon = /* @__PURE__ */ themeable("PanelBottom", LucidePanelBottom);
export const PanelRightIcon = /* @__PURE__ */ themeable("PanelRight", LucidePanelRight);
export const PanelRightOpen = /* @__PURE__ */ themeable("PanelRightOpen", LucidePanelRightOpen);
export const PanelsTopLeftIcon = /* @__PURE__ */ themeable("PanelsTopLeft", LucidePanelsTopLeft);
export const PaperclipIcon = /* @__PURE__ */ themeable("Paperclip", LucidePaperclip);
export const PauseIcon = /* @__PURE__ */ themeable("Pause", LucidePause);
export const PenLine = /* @__PURE__ */ themeable("PenLine", LucidePenLine);
export const PenLineIcon = /* @__PURE__ */ themeable("PenLine", LucidePenLine);
export const PencilIcon = /* @__PURE__ */ themeable("Pencil", LucidePencil);
export const PencilRulerIcon = /* @__PURE__ */ themeable("PencilRuler", LucidePencilRuler);
export const PictureInPicture2 = /* @__PURE__ */ themeable(
  "PictureInPicture2",
  LucidePictureInPicture2,
);
export const PilcrowIcon = /* @__PURE__ */ themeable("Pilcrow", LucidePilcrow);
export const PinIcon = /* @__PURE__ */ themeable("Pin", LucidePin);
export const PinOffIcon = /* @__PURE__ */ themeable("PinOff", LucidePinOff);
export const Play = /* @__PURE__ */ themeable("Play", LucidePlay);
export const PlayIcon = /* @__PURE__ */ themeable("Play", LucidePlay);
export const Plug2Icon = /* @__PURE__ */ themeable("Plug2", LucidePlug2);
export const Plus = /* @__PURE__ */ themeable("Plus", LucidePlus);
export const PlusIcon = /* @__PURE__ */ themeable("Plus", LucidePlus);
export const Power = /* @__PURE__ */ themeable("Power", LucidePower);
export const PresentationIcon = /* @__PURE__ */ themeable("Presentation", LucidePresentation);
export const QrCodeIcon = /* @__PURE__ */ themeable("QrCode", LucideQrCode);
export const QuoteIcon = /* @__PURE__ */ themeable("Quote", LucideQuote);
export const RadioTower = /* @__PURE__ */ themeable("RadioTower", LucideRadioTower);
export const Redo2Icon = /* @__PURE__ */ themeable("Redo2", LucideRedo2);
export const RefreshCwIcon = /* @__PURE__ */ themeable("RefreshCw", LucideRefreshCw);
export const Reply = /* @__PURE__ */ themeable("Reply", LucideReply);
export const RotateCcw = /* @__PURE__ */ themeable("RotateCcw", LucideRotateCcw);
export const RotateCcwIcon = /* @__PURE__ */ themeable("RotateCcw", LucideRotateCcw);
export const RotateCwIcon = /* @__PURE__ */ themeable("RotateCw", LucideRotateCw);
export const RouteIcon = /* @__PURE__ */ themeable("Route", LucideRoute);
export const Rows3Icon = /* @__PURE__ */ themeable("Rows3", LucideRows3);
export const ScaleIcon = /* @__PURE__ */ themeable("Scale", LucideScale);
export const ScanIcon = /* @__PURE__ */ themeable("Scan", LucideScan);
export const SearchIcon = /* @__PURE__ */ themeable("Search", LucideSearch);
export const SendIcon = /* @__PURE__ */ themeable("Send", LucideSend);
export const Server = /* @__PURE__ */ themeable("Server", LucideServer);
export const ServerIcon = /* @__PURE__ */ themeable("Server", LucideServer);
export const SettingsIcon = /* @__PURE__ */ themeable("Settings", LucideSettings);
export const Settings2Icon = /* @__PURE__ */ themeable("Settings2", LucideSettings2);
export const ShieldIcon = /* @__PURE__ */ themeable("Shield", LucideShield);
export const ShieldCheckIcon = /* @__PURE__ */ themeable("ShieldCheck", LucideShieldCheck);
export const ShieldOffIcon = /* @__PURE__ */ themeable("ShieldOff", LucideShieldOff);
export const ShieldQuestionIcon = /* @__PURE__ */ themeable("ShieldQuestion", LucideShieldQuestion);
export const SlidersHorizontal = /* @__PURE__ */ themeable(
  "SlidersHorizontal",
  LucideSlidersHorizontal,
);
export const SlidersHorizontalIcon = /* @__PURE__ */ themeable(
  "SlidersHorizontal",
  LucideSlidersHorizontal,
);
export const Smartphone = /* @__PURE__ */ themeable("Smartphone", LucideSmartphone);
export const SmartphoneIcon = /* @__PURE__ */ themeable("Smartphone", LucideSmartphone);
export const SmilePlusIcon = /* @__PURE__ */ themeable("SmilePlus", LucideSmilePlus);
export const Square = /* @__PURE__ */ themeable("Square", LucideSquare);
export const SquareIcon = /* @__PURE__ */ themeable("Square", LucideSquare);
export const SquareArrowOutUpRightIcon = /* @__PURE__ */ themeable(
  "SquareArrowOutUpRight",
  LucideSquareArrowOutUpRight,
);
export const SquareMenuIcon = /* @__PURE__ */ themeable("SquareMenu", LucideSquareMenu);
export const SquarePenIcon = /* @__PURE__ */ themeable("SquarePen", LucideSquarePen);
export const SquareSplitHorizontal = /* @__PURE__ */ themeable(
  "SquareSplitHorizontal",
  LucideSquareSplitHorizontal,
);
export const SquareSplitVertical = /* @__PURE__ */ themeable(
  "SquareSplitVertical",
  LucideSquareSplitVertical,
);
export const StarIcon = /* @__PURE__ */ themeable("Star", LucideStar);
export const SunIcon = /* @__PURE__ */ themeable("Sun", LucideSun);
export const TagIcon = /* @__PURE__ */ themeable("Tag", LucideTag);
export const TargetIcon = /* @__PURE__ */ themeable("Target", LucideTarget);
export const TerminalIcon = /* @__PURE__ */ themeable("Terminal", LucideTerminal);
export const TerminalSquare = /* @__PURE__ */ themeable("TerminalSquare", LucideTerminalSquare);
export const TextIcon = /* @__PURE__ */ themeable("Text", LucideText);
export const TextSearchIcon = /* @__PURE__ */ themeable("TextSearch", LucideTextSearch);
export const TextWrapIcon = /* @__PURE__ */ themeable("TextWrap", LucideTextWrap);
export const TicketIcon = /* @__PURE__ */ themeable("Ticket", LucideTicket);
export const Trash2 = /* @__PURE__ */ themeable("Trash2", LucideTrash2);
export const Trash2Icon = /* @__PURE__ */ themeable("Trash2", LucideTrash2);
export const TrendingDownIcon = /* @__PURE__ */ themeable("TrendingDown", LucideTrendingDown);
export const TrendingUpIcon = /* @__PURE__ */ themeable("TrendingUp", LucideTrendingUp);
export const TriangleAlertIcon = /* @__PURE__ */ themeable("TriangleAlert", LucideTriangleAlert);
export const Type = /* @__PURE__ */ themeable("Type", LucideType);
export const TypeIcon = /* @__PURE__ */ themeable("Type", LucideType);
export const Undo2 = /* @__PURE__ */ themeable("Undo2", LucideUndo2);
export const Undo2Icon = /* @__PURE__ */ themeable("Undo2", LucideUndo2);
export const Unlink2 = /* @__PURE__ */ themeable("Unlink2", LucideUnlink2);
export const Unlink2Icon = /* @__PURE__ */ themeable("Unlink2", LucideUnlink2);
export const UnplugIcon = /* @__PURE__ */ themeable("Unplug", LucideUnplug);
export const UploadIcon = /* @__PURE__ */ themeable("Upload", LucideUpload);
export const UserIcon = /* @__PURE__ */ themeable("User", LucideUser);
export const UserCheckIcon = /* @__PURE__ */ themeable("UserCheck", LucideUserCheck);
export const UserLockIcon = /* @__PURE__ */ themeable("UserLock", LucideUserLock);
export const UserPlusIcon = /* @__PURE__ */ themeable("UserPlus", LucideUserPlus);
export const UserRoundIcon = /* @__PURE__ */ themeable("UserRound", LucideUserRound);
export const UserRoundXIcon = /* @__PURE__ */ themeable("UserRoundX", LucideUserRoundX);
export const UsersIcon = /* @__PURE__ */ themeable("Users", LucideUsers);
export const WifiOffIcon = /* @__PURE__ */ themeable("WifiOff", LucideWifiOff);
export const WorkflowIcon = /* @__PURE__ */ themeable("Workflow", LucideWorkflow);
export const WrapTextIcon = /* @__PURE__ */ themeable("WrapText", LucideWrapText);
export const WrenchIcon = /* @__PURE__ */ themeable("Wrench", LucideWrench);
export const X = /* @__PURE__ */ themeable("X", LucideX);
export const XIcon = /* @__PURE__ */ themeable("X", LucideX);
export const XCircleIcon = /* @__PURE__ */ themeable("XCircle", LucideXCircle);
export const ZapIcon = /* @__PURE__ */ themeable("Zap", LucideZap);
