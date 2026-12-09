import Link from "next/link";
import { T } from "@/lib/team/strings";

export default function Denied() {
  return <div className="tm-card" role="alert"><h1>{T.denied.title}</h1><p>{T.denied.body}</p><Link className="tm-btn auto" href="/team/">{T.denied.home}</Link></div>;
}
