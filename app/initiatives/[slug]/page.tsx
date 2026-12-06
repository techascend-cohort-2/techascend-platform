import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import Nav from "@/components/Nav";
import Footer from "@/components/Footer";
import { initiatives } from "@/lib/initiatives";
import styles from "../initiatives.module.css";
type Props = { params: Promise<{ slug: string }> };
export function generateStaticParams() { return initiatives.filter(i=>i.slug!=="global-talent-pitch-2027").map(i=>({slug:i.slug})); }
export async function generateMetadata({params}: Props): Promise<Metadata> { const {slug}=await params; const item=initiatives.find(i=>i.slug===slug); return item ? {title:item.title+" | TechAscend",description:item.description} : {}; }
export default async function InitiativePage({params}: Props) {
 const {slug}=await params; const item=initiatives.find(i=>i.slug===slug); if(!item) notFound();
 return <><Nav/><main><section className={styles.hero}><div className={styles.container}><Link className={styles.back} href="/initiatives">← All initiatives</Link><p className={styles.eyebrow}>{item.status} · TECHASCEND</p><h1>{item.title}</h1><p>{item.tagline}</p><p>{item.description}</p></div></section><section className={styles.section}><div className={styles.container}><div className={styles.grid}>{[["How it could work",item.format],["Who can contribute",item.people],["How we would measure impact",item.impact]].map(([title,copy])=><article key={title} className={styles.card}><h2>{title}</h2><p>{copy}</p></article>)}</div></div></section><section className={styles.soft}><div className={styles.container}><h2>Be part of something meaningful.</h2><p>This initiative is in planning. Event dates, eligibility, funding and participation details will be announced once confirmed. Applying to TechAscend is not registration for this initiative.</p><div className={styles.actions}><Link className={styles.primary} href="/apply">Apply to TechAscend →</Link><Link href="/apply?role=partner">Discuss a partnership →</Link></div></div></section></main><Footer/></>;
}
