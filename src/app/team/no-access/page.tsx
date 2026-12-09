import "@/styles/team.css";
import { T } from "@/lib/team/strings";
import { staffLogout } from "@/server/auth/actions";

export const metadata = { title: "Team — Vishwaship", robots: { index: false, follow: false } };
export default function NoAccess() {
  return (
    <div className="tm"><div className="tm-pubtop">{T.portalName}</div>
      <main className="tm-pub"><div className="tm-card" role="alert"><h1>{T.noAccess.title}</h1><p>{T.noAccess.body}</p>
        <form action={staffLogout}><button className="tm-btn alt" type="submit">{T.nav.signOut}</button></form></div></main>
    </div>
  );
}
