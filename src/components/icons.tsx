import React from 'react';
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  Copy,
  EllipsisVertical,
  FileText,
  Image as ImageIcon,
  Lock,
  MessageCircle,
  Plus,
  Radio,
  Reply,
  Search,
  SendHorizontal,
  Settings,
  Trash2,
  Users,
  Video,
  X,
} from 'lucide-react-native';

type IconProps = { color: string; size?: number };

const stroke = 2;

export function SearchIcon({ color, size = 22 }: IconProps) {
  return <Search color={color} size={size} strokeWidth={stroke} />;
}

export function ChatIcon({ color, size = 22 }: IconProps) {
  return <MessageCircle color={color} size={size} strokeWidth={stroke} />;
}

export function PeopleIcon({ color, size = 22 }: IconProps) {
  return <Users color={color} size={size} strokeWidth={stroke} />;
}

export function SendIcon({ color, size = 20 }: IconProps) {
  return <SendHorizontal color={color} size={size} strokeWidth={stroke} />;
}

export function ChevronLeftIcon({ color, size = 22 }: IconProps) {
  return <ChevronLeft color={color} size={size} strokeWidth={2.25} />;
}

export function MoreIcon({ color, size = 20 }: IconProps) {
  return <EllipsisVertical color={color} size={size} strokeWidth={stroke} />;
}

export function LockIcon({ color, size = 16 }: IconProps) {
  return <Lock color={color} size={size} strokeWidth={stroke} />;
}

export function PlusIcon({ color, size = 20 }: IconProps) {
  return <Plus color={color} size={size} strokeWidth={2.25} />;
}

export function CloseIcon({ color, size = 20 }: IconProps) {
  return <X color={color} size={size} strokeWidth={2.25} />;
}

export function ReplyIcon({ color, size = 20 }: IconProps) {
  return <Reply color={color} size={size} strokeWidth={2.25} />;
}

export function TrashIcon({ color, size = 20 }: IconProps) {
  return <Trash2 color={color} size={size} strokeWidth={stroke} />;
}

export function CopyIcon({ color, size = 20 }: IconProps) {
  return <Copy color={color} size={size} strokeWidth={stroke} />;
}

export function SettingsIcon({ color, size = 20 }: IconProps) {
  return <Settings color={color} size={size} strokeWidth={stroke} />;
}

export function CameraIcon({ color, size = 22 }: IconProps) {
  return <Camera color={color} size={size} strokeWidth={stroke} />;
}

export function PhotoIcon({ color, size = 22 }: IconProps) {
  return <ImageIcon color={color} size={size} strokeWidth={stroke} />;
}

export function VideoIcon({ color, size = 22 }: IconProps) {
  return <Video color={color} size={size} strokeWidth={stroke} />;
}

export function FileIcon({ color, size = 22 }: IconProps) {
  return <FileText color={color} size={size} strokeWidth={stroke} />;
}

export function DirectIcon({ color, size = 22 }: IconProps) {
  return <Radio color={color} size={size} strokeWidth={stroke} />;
}

export function ChevronRightIcon({ color, size = 20 }: IconProps) {
  return <ChevronRight color={color} size={size} strokeWidth={stroke} />;
}
