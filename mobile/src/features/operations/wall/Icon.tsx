import React from "react";
import Activity from "lucide-react-native/icons/activity";
import Timer from "lucide-react-native/icons/timer";
import CircleAlert from "lucide-react-native/icons/circle-alert";
import Database from "lucide-react-native/icons/database";
import Cloud from "lucide-react-native/icons/cloud";
import CirclePause from "lucide-react-native/icons/circle-pause";
import CloudOff from "lucide-react-native/icons/cloud-off";
import ListChecks from "lucide-react-native/icons/list-checks";
import Network from "lucide-react-native/icons/network";
import BellRing from "lucide-react-native/icons/bell-ring";
import ChartNoAxesCombined from "lucide-react-native/icons/chart-no-axes-combined";
import Waypoints from "lucide-react-native/icons/waypoints";
import Monitor from "lucide-react-native/icons/monitor";
import Smartphone from "lucide-react-native/icons/smartphone";
import Webhook from "lucide-react-native/icons/webhook";
import Server from "lucide-react-native/icons/server";
import HardDrive from "lucide-react-native/icons/hard-drive";
import CarFront from "lucide-react-native/icons/car-front";
import Send from "lucide-react-native/icons/send";
import FileSearch from "lucide-react-native/icons/file-search";
import FileText from "lucide-react-native/icons/file-text";
import ClipboardCheck from "lucide-react-native/icons/clipboard-check";
import CircleCheck from "lucide-react-native/icons/circle-check";
import History from "lucide-react-native/icons/history";
import LockKeyhole from "lucide-react-native/icons/lock-keyhole";
import BookOpen from "lucide-react-native/icons/book-open";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import X from "lucide-react-native/icons/x";
import Check from "lucide-react-native/icons/check";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import Maximize from "lucide-react-native/icons/maximize";
import Minimize from "lucide-react-native/icons/minimize";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import SlidersHorizontal from "lucide-react-native/icons/sliders-horizontal";
import Pause from "lucide-react-native/icons/pause";
import Play from "lucide-react-native/icons/play";
import Info from "lucide-react-native/icons/info";
import Clock3 from "lucide-react-native/icons/clock-3";
import Search from "lucide-react-native/icons/search";
import CircleHelp from "lucide-react-native/icons/circle-help";
import TriangleAlert from "lucide-react-native/icons/triangle-alert";
import ShieldCheck from "lucide-react-native/icons/shield-check";
import Boxes from "lucide-react-native/icons/boxes";
import Layers3 from "lucide-react-native/icons/layers-3";
import GitBranch from "lucide-react-native/icons/git-branch";
import Mail from "lucide-react-native/icons/mail";
import KeyRound from "lucide-react-native/icons/key-round";
import ImagePlus from "lucide-react-native/icons/image-plus";
import House from "lucide-react-native/icons/house";
import HandCoins from "lucide-react-native/icons/hand-coins";
import LogIn from "lucide-react-native/icons/log-in";
import RadioTower from "lucide-react-native/icons/radio-tower";
import ArrowLeft from "lucide-react-native/icons/arrow-left";
import OctagonAlert from "lucide-react-native/icons/octagon-alert";
import ChartSpline from "lucide-react-native/icons/chart-spline";
import Unplug from "lucide-react-native/icons/unplug";
import Cpu from "lucide-react-native/icons/cpu";
import ScanEye from "lucide-react-native/icons/scan-eye";
import StepBack from "lucide-react-native/icons/step-back";
import StepForward from "lucide-react-native/icons/step-forward";
import Start from "lucide-react-native/icons/skip-back";
import ShieldBan from "lucide-react-native/icons/shield-ban";
import Bot from "lucide-react-native/icons/bot";
import CloudLightning from "lucide-react-native/icons/cloud-lightning";
import UsersRound from "lucide-react-native/icons/users-round";
const glyphs = {
  UsersRound,
  Activity,
  Timer,
  CircleAlert,
  Database,
  Cloud,
  CirclePause,
  CloudOff,
  ListChecks,
  Network,
  BellRing,
  ChartNoAxesCombined,
  Waypoints,
  Monitor,
  Smartphone,
  Webhook,
  Server,
  HardDrive,
  CarFront,
  Send,
  FileSearch,
  FileText,
  ClipboardCheck,
  CircleCheck,
  History,
  LockKeyhole,
  BookOpen,
  ChevronLeft,
  X,
  Check,
  ChevronDown,
  Maximize,
  Minimize,
  RefreshCw,
  SlidersHorizontal,
  Pause,
  Play,
  Info,
  Clock3,
  Search,
  CircleHelp,
  TriangleAlert,
  ShieldCheck,
  Boxes,
  Layers3,
  GitBranch,
  Mail,
  KeyRound,
  ImagePlus,
  House,
  HandCoins,
  LogIn,
  RadioTower,
  ArrowLeft,
  OctagonAlert,
  ChartSpline,
  Unplug,
  Cpu,
  ScanEye,
  StepBack,
  StepForward,
  Start,
  ShieldBan,
  Bot,
  CloudLightning,
};
export type Glyph = keyof typeof glyphs;
export function Icon({ name }: { name: Glyph }) {
  const Draw = glyphs[name];
  return (
    <span className="ico" aria-hidden="true">
      <Draw size={20} strokeWidth={1.85} color="currentColor" />
    </span>
  );
}
