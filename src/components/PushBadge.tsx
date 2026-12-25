import { BadgeCheck } from "lucide-react";

/** Green "Recommended" badge on top of the courier card we push (src/lib/push-courier.ts). The card itself gets class "push-on". */
export const PushBadge = ({ label }: { label: string }) => <span className="push-badge"><BadgeCheck size={14} aria-hidden="true" />{label}</span>;
