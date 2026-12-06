import type { Metadata } from "next";
import Link from "next/link";
import Nav from "@/components/Nav";
import Footer from "@/components/Footer";
import { initiatives } from "@/lib/initiatives";
import styles from "./initiatives.module.css";
export const metadata: Metadata = { title: "Global Initiatives | TechAscend", description: "Discover ten proposed TechAscend initiatives connecting African talent, innovation, opportunity and community impact." };
export default function InitiativesPage() {
 return <><Nav/><main>
 <section className={styles.hero}><div className={styles.container}><p className={styles.eyebrow}>TECHASCEND · GLOBAL INITIATIVES</p><h1>Your talent. <span>A global stage.</span></h1><p>Ten ambitious initiatives designed to help young people build, get discovered, give back and feel proud of what they achieve together.</p><p className={styles.note}>Our roadmap is in development. Dates, partners, awards and opportunities are subject to confirmation.</p><Link className={styles.primary} href="/apply">Apply to TechAscend →</Link></div></section>
 <section className={styles.section}><div className={styles.container}><p className={styles.eyebrow}>EXPLORE THE ROADMAP</p><h2>Ten ways to make an impact</h2><div className={styles.grid}>{initiatives.map((item,i)=><article key={item.slug} className={styles.card}><div className={styles.meta}><span>{String(i+1).padStart(2,"0")}</span><span>{item.status}</span></div><h3>{item.title}</h3><strong>{item.tagline}</strong><p>{item.description}</p><Link href={`/initiatives/${item.slug}`}>Explore initiative →</Link></article>)}</div></div></section>
 <section className={styles.soft}><div className={styles.container}><p className={styles.eyebrow}>TECHASCEND LEGENDS · PROPOSED</p><h2>Celebrate the people behind the movement.</h2><p>We envision recognizing founding volunteers, rising talents, global ambassadors and contributors to landmark achievements through consent-based profiles, certificates and public appreciation. These would be TechAscend recognitions, independent of Guinness certification.</p><Link className={styles.primary} href="/apply?role=partner">Discuss a partnership →</Link></div></section>
 </main><Footer/></>;
}
