import {
  Activity, ArrowLeft, Backpack, BookOpen, CircleAlert, CircleCheck, Download, Drama, FileJson, Gem, ListOrdered, Loader2,
  Printer, Save, Shield, Skull,
  Sparkles, UserRound,
} from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  api, type Attribute, type CharacterInput, type CharacterKind, type Creation, type Priority, type ValidationReport,
} from "@/api/client";
import Section, { Field } from "@/components/editor/Section";
import KnowledgeAndMana from "@/components/KnowledgeAndMana";
import MonsterSection from "@/components/MonsterSection";
import NumberStepper from "@/components/NumberStepper";
import ResourcesSection from "@/components/ResourcesSection";
import RelationsField from "@/components/RelationsField";
import RoleChoices from "@/components/RoleChoices";
import RolePicker from "@/components/RolePicker";
import SkillsSection from "@/components/SkillsSection";
import TraitsSection from "@/components/TraitsSection";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useRules } from "@/hooks/useRules";
import { creationBudget } from "@/lib/budget";
import { exportCharacter } from "@/lib/characterFile";
import { ATTRIBUTE_LABELS } from "@/lib/labels";
import { applyRoleEffects, roleFloors } from "@/lib/roleEffects";
import { cn } from "@/lib/utils";
import RulesLink from "@/rules/RulesLink";

export const KIND_LABELS: Record<CharacterKind, string> = { pj: "PJ", pnj: "PNJ", monstre: "Monstre" };
const PRIORITY_FIELDS = [
  ["roles", "Rôles"],
  ["attributes", "Attributs"],
  ["skill_groups", "Groupes de compétence"],
  ["money", "Sous"],
] as const;
const EXTRA_PC = [["relations", "Relations"], ["magic", "Magie"], ["bottes", "Bottes (×2)"]] as const;
const NONE = "none";

const SECTIONS = [
  { id: "identite", title: "Identité", icon: UserRound },
  { id: "monstre", title: "Monstre", icon: Skull, monsterOnly: true },
  { id: "priorites", title: "Priorités", icon: ListOrdered, rulesOnly: true },
  { id: "traits", title: "Traits", icon: Drama },
  { id: "attributs", title: "Attributs", icon: Activity },
  { id: "roles", title: "Rôles", icon: Shield },
  { id: "competences", title: "Compétences", icon: BookOpen },
  { id: "connaissances", title: "Mana et connaissances", icon: Sparkles },
  { id: "ressources", title: "Ressources", icon: Gem },
  { id: "equipement", title: "Équipement et relations", icon: Backpack },
] as const;
type SectionId = (typeof SECTIONS)[number]["id"];

/** Section de l'éditeur concernée par un problème de validation. */
function sectionOf(field: string): SectionId {
  if (field.startsWith("monster")) return "monstre";
  if (field === "creation.money_spent" || field === "relations") return "equipement";
  if (field.startsWith("creation.role_choices") || field === "roles") return "roles";
  if (field.startsWith("creation.priorities")) return "priorites";
  if (field.startsWith("traits")) return "traits";
  if (field.startsWith("attributes") || field === "magic") return "attributs";
  if (field.startsWith("skill_groups") || field.startsWith("skills")) return "competences";
  if (field.startsWith("pools")) return "competences";
  if (field.startsWith("knowledges") || field === "mana") return "connaissances";
  if (field.startsWith("resources") || field.startsWith("selections") || field === "bottes") return "ressources";
  return "identite";
}

const scrollTo = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });

type Props = {
  id: number | null; kind: CharacterKind; onClose: () => void;
  /** Des modifications attendent d'être enregistrées (ou plus) : l'app demande avant de quitter. */
  onUnsaved: (unsaved: boolean) => void;
};

export default function CharacterEditor({ id, kind, onClose, onUnsaved }: Props) {
  const rules = useRules();
  // Un PJ se crée selon les règles ; PNJ et monstres en saisie libre (modifiable).
  // Un nouveau monstre part de l'entité de base : ses caractéristiques lui ouvrent le reste.
  const [c, setC] = useState<CharacterInput>({
    name: "", kind, creation_mode: kind === "pj" ? "rules" : "free",
    monster: kind === "monstre" ? { traits: [], natural_armor: 0 } : null,
  });
  const [report, setReport] = useState<ValidationReport | null>(null);
  const [saving, setSaving] = useState(false);
  // Recalcul des PCR à l'enregistrement. Coché automatiquement si on touche aux rôles ou aux choix.
  const [syncRoles, setSyncRoles] = useState(false);
  // Modification hors règles (personnage selon les règles déjà enregistré) : ni bornes ni valeurs imposées
  // par les rôles ; la validation reste affichée, à titre indicatif. Vaut pour cette modification seulement.
  const [offRules, setOffRules] = useState(false);

  useEffect(() => () => onUnsaved(false), []); // plus d'éditeur, plus rien à perdre

  useEffect(() => {
    if (id === null) return;
    api
      .GET("/api/characters/{character_id}", { params: { path: { character_id: id } } })
      .then(({ data }) => data && setC(data));
  }, [id]);

  // Validation en direct par le backend, 300 ms après la dernière modification.
  useEffect(() => {
    const t = setTimeout(() => {
      api.POST("/api/rules/validate", { body: { ...c, name: c.name || "?" } }).then(({ data }) => setReport(data ?? null));
    }, 300);
    return () => clearTimeout(t);
  }, [c]);

  // Nouveau PJ ou mise à jour des rôles demandée : on applique tout de suite ce que donnent les rôles,
  // comme le fera le backend à l'enregistrement.
  const appliesRoles = c.kind === "pj" && c.creation_mode !== "free" && !offRules && (id === null || syncRoles);
  useEffect(() => {
    if (!rules || !appliesRoles) return;
    const patch = applyRoleEffects(rules, c, report);
    if (patch) setC((prev) => ({ ...prev, ...patch }));
  }, [rules, report, appliesRoles]);

  if (!rules) {
    return (
      <div className="grid gap-4">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-48" />
        <Skeleton className="h-48" />
      </div>
    );
  }

  // Toute saisie passe par `set` (pas le chargement ni les points des rôles, qui appellent `setC`).
  const set = (patch: Partial<CharacterInput>) => { onUnsaved(true); setC((prev) => ({ ...prev, ...patch })); };
  const rulesMode = c.creation_mode !== "free";
  // Règles imposées à la saisie (bornes, valeurs des rôles en lecture seule) : pas hors règles.
  const strict = rulesMode && !offRules;
  const isPC = (c.kind ?? "pj") === "pj";
  // Points restants (mode règles uniquement) : affichés, et bornent les boutons « + » (`bounds`).
  const budget = rulesMode ? creationBudget(rules, c, report) : null;
  const bounds = strict ? budget : null;
  const creation: Creation = c.creation ?? {};
  const setCreation = (patch: Partial<Creation>) => set({ creation: { ...creation, ...patch } });
  // Limites d'attributs : celles calculées par le backend, traits compris (Aptitude, Hybride...).
  const limits = rulesMode && c.species
    ? report?.trait_effects?.attribute_limits ?? rules.species_limits[c.species]
    : undefined;
  const issues = report?.issues ?? [];
  const issueFor = (field: string) => issues.find((i) => i.field === field)?.message;
  const issueCount = (section: SectionId) => issues.filter((i) => sectionOf(i.field) === section).length;
  const floors = roleFloors(report);
  const isMonster = c.kind === "monstre";
  // Monstre avec caractéristiques : on n'affiche que ce qu'il possède (et ce qui a encore des points, pour pouvoir les retirer).
  const access = isMonster ? report?.monster_access ?? null : null;
  const hiddenSections = new Set<SectionId>(access ? [
    ...((c.traits ?? []).length ? [] : ["traits" as const]),
    ...((c.roles?.primary ?? []).length + (c.roles?.secondary ?? []).length ? [] : ["roles" as const]),
    ...(access.magic || access.knowledges || (c.mana?.max ?? 0) > 0 || Object.keys(c.knowledges ?? {}).length ? [] : ["connaissances" as const]),
  ] : []);
  const sections = SECTIONS.filter((s) => (!("rulesOnly" in s) || rulesMode) && (!("monsterOnly" in s) || isMonster)
    && !hiddenSections.has(s.id));
  const shown = (id: SectionId) => sections.some((s) => s.id === id);

  const save = async () => {
    if (!c.name.trim()) {
      toast.error("Le personnage doit avoir un nom.");
      scrollTo("identite");
      return;
    }
    setSaving(true);
    const body = { ...c, creation: rulesMode ? creation : null, relations: (c.relations ?? []).filter((r) => r.trim()) };
    const res =
      id === null
        ? await api.POST("/api/characters", { body })
        : await api.PATCH("/api/characters/{character_id}", {
            params: { path: { character_id: id }, query: { sync_roles: syncRoles, off_rules: rulesMode && offRules } },
            body,
          });
    setSaving(false);
    if (res.error) {
      toast.error("Enregistrement impossible", { description: JSON.stringify(res.error).slice(0, 200) });
    } else {
      toast.success(`${c.name} enregistré`, { description: report?.valid ? "Personnage valide." : "Brouillon : il reste des points à compléter." });
      onUnsaved(false);
      onClose();
    }
  };

  const gauges = rulesMode && report
    ? [
        { label: "Points de création", short: "PC", spent: report.pc_spent, total: report.pc_total },
        { label: "Attributs", short: "Attr.", spent: report.attribute_points_spent, total: report.attribute_points_available },
        { label: "Points de groupe", short: "Groupes", spent: report.skill_group_points_spent, total: report.skill_group_points_available },
        { label: "Sous", short: "Sous", spent: creation.money_spent ?? 0, total: report.money_available },
      ]
    : [];

  return (
    <form className="flex flex-col gap-6" onSubmit={(e) => { e.preventDefault(); save(); }}>
      {/* En-tête */}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="ghost" size="icon" aria-label="Retour" onClick={onClose}><ArrowLeft /></Button>
        <div className="min-w-0 flex-1 basis-48">
          <h1 className="truncate text-2xl font-semibold">{c.name || (id === null ? "Nouveau personnage" : "…")}</h1>
          <div className="flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground">
            <Badge variant="secondary">{KIND_LABELS[c.kind ?? "pj"]}</Badge>
            <Badge variant="outline">{rulesMode ? "Selon les règles" : "Création libre"}</Badge>
            {rulesMode && (c.off_rules || offRules) && <Badge variant="outline">hors règles</Badge>}
            {c.species && <span className="capitalize">{c.species}</span>}
          </div>
        </div>
        <div className="flex w-full gap-2 sm:w-auto">
          {id !== null && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="outline" className="flex-1 sm:flex-none"><Download data-icon="inline-start" />Exporter</Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => { location.hash = `#/fiche/${id}`; }}><Printer />Fiche imprimable</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => exportCharacter(id)}><FileJson />Fichier JSON</DropdownMenuItem>
                <p className="max-w-56 px-2 py-1.5 text-xs text-muted-foreground">Version enregistrée : enregistre d'abord tes modifications.</p>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <Button type="button" variant="outline" className="flex-1 sm:flex-none" onClick={onClose}>Annuler</Button>
          <Button type="submit" className="flex-1 sm:flex-none" disabled={saving}>
            {saving ? <Loader2 className="animate-spin" data-icon="inline-start" /> : <Save data-icon="inline-start" />}
            Enregistrer
          </Button>
        </div>
      </div>

      <div className="grid items-start gap-6 @4xl/main:grid-cols-[1fr_300px]">
        <div className="flex min-w-0 flex-col gap-6">
          {/* Identité */}
          <Section id="identite" action={<RulesLink page="creation" section="choix-de-l-espece" />} title="Identité" icon={UserRound} issues={issueCount("identite")}>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="Nom">
                <Input required value={c.name} placeholder="Nom du personnage" onChange={(e) => set({ name: e.target.value })} />
              </Field>
              <Field label="Type">
                <Select value={c.kind ?? "pj"} onValueChange={(v) => set({ kind: v as CharacterKind })}>
                  <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {Object.entries(KIND_LABELS).map(([k, label]) => <SelectItem key={k} value={k}>{label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </Field>
              <Field label="Création">
                <Select value={c.creation_mode ?? "rules"} onValueChange={(v) => set({ creation_mode: v as "rules" | "free" })}>
                  <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="rules">Selon les règles</SelectItem>
                    <SelectItem value="free">Libre (sans vérification des règles)</SelectItem>
                  </SelectContent>
                </Select>
                {rulesMode && id !== null && (
                  <Label className="flex items-center gap-2 font-normal">
                    <Checkbox checked={offRules} onCheckedChange={(v) => setOffRules(v === true)} />
                    Modifier hors règles
                  </Label>
                )}
              </Field>
              <Field label="Espèce">
                {strict ? (
                  <Select value={c.species ?? undefined} onValueChange={(v) => set({ species: v })}>
                    <SelectTrigger className={cn("w-full", c.species && "capitalize")} aria-invalid={!!issueFor("species") || undefined}>
                      <SelectValue placeholder="Choisir une espèce" />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.keys(rules.species_limits).map((s) => <SelectItem key={s} value={s} className="capitalize">{s}</SelectItem>)}
                    </SelectContent>
                  </Select>
                ) : (
                  <>
                    <Input list="species-list" placeholder="loup, dragon…" value={c.species ?? ""}
                      onChange={(e) => set({ species: e.target.value || null })} />
                    <datalist id="species-list">
                      {Object.keys(rules.species_limits).map((s) => <option key={s} value={s} />)}
                    </datalist>
                  </>
                )}
              </Field>
              <Field label="Âge">
                <Input type="number" min={0} value={c.age ?? ""} placeholder="—"
                  onChange={(e) => set({ age: e.target.value ? Number(e.target.value) : null })} />
              </Field>
            </div>
          </Section>

          {shown("monstre") && (
            <Section id="monstre" title="Monstre" icon={Skull} issues={issueCount("monstre")}
              description="Caractéristiques : ce qu'elles n'ouvrent pas n'existe pas pour ce monstre.">
              <MonsterSection rules={rules} monster={c.monster} access={access} onChange={(monster) => set({ monster })} />
            </Section>
          )}

          {/* Priorités */}
          {rulesMode && (
            <Section id="priorites" action={<RulesLink page="creation" section="choix-des-priorites" />} title="Priorités" icon={ListOrdered} issues={issueCount("priorites")}
              description={`Chaque priorité coûte des points de création : ${report?.pc_spent ?? 0} / ${report?.pc_total ?? rules.start_pc} PC dépensés`
                + (report && report.pc_total !== rules.start_pc ? ` (${rules.start_pc} de base, ${report.pc_total - rules.start_pc > 0 ? "+" : ""}${report.pc_total - rules.start_pc} par les traits).` : ".")}>
              <div className="flex flex-col gap-5">
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  {PRIORITY_FIELDS.map(([key, label]) => (
                    <Field key={key} label={label}>
                      <Select value={creation.priorities?.[key] ?? NONE}
                        onValueChange={(v) => setCreation({ priorities: { ...creation.priorities, [key]: v === NONE ? null : (v as Priority) } })}>
                        <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NONE}>—</SelectItem>
                          {Object.entries(rules.priorities).map(([p, row]) => (
                            <SelectItem key={p} value={p}>
                              <span className="font-semibold">{p}</span>
                              <span className="text-muted-foreground">· {row.cost} PC</span>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </Field>
                  ))}
                </div>
                <div>
                  <p className="mb-2 text-xs font-medium text-muted-foreground">PC restants ({Math.max(0, budget?.pcLeft ?? 0)})</p>
                  <div className="flex flex-wrap gap-6">
                    {EXTRA_PC.map(([k, label]) => (
                      <Field key={k} label={label}>
                        <NumberStepper
                          value={creation.extra_pc?.[k] ?? 0}
                          max={bounds ? (creation.extra_pc?.[k] ?? 0) + Math.max(0, bounds.pcLeft) : undefined}
                          onChange={(v) => {
                            const extra = { ...creation.extra_pc, [k]: v };
                            set({
                              creation: { ...creation, extra_pc: extra },
                              // Hors règles, magie et bottes se saisissent directement.
                              ...(strict && {
                                magic: (floors.stats.magic ?? 0) + (extra.magic ?? 0),
                                bottes: (floors.stats.bottes ?? 0) + (extra.bottes ?? 0) * rules.bottes_per_pc,
                              }),
                            });
                          }}
                        />
                      </Field>
                    ))}
                  </div>
                </div>
              </div>
            </Section>
          )}

          {/* Traits */}
          {shown("traits") && <Section id="traits" action={<RulesLink page="traits" />} title="Traits" icon={Drama} issues={issueCount("traits")}
            description="Les bonus coûtent des PC, les malus en rapportent.">
            <TraitsSection rules={rules} traits={c.traits ?? []} species={c.species} report={report} rulesMode={rulesMode}
              onChange={(traits) => { setSyncRoles(true); set({ traits }); }} />
          </Section>}

          {/* Attributs */}
          <Section id="attributs" action={<RulesLink page="creation" section="repartition-des-attributs" />} title="Attributs" icon={Activity} issues={issueCount("attributs")}
            description={rulesMode
              ? `${report?.attribute_points_spent ?? 0} / ${report?.attribute_points_available ?? "?"} points répartis, dans les limites de l'espèce.`
              : undefined}>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {rules.attributes.filter((a) => !access || access.attributes.includes(a) || (c.attributes?.[a] ?? 0) > 0).map((a: Attribute) => {
                const value = c.attributes?.[a] ?? 0;
                // Mode règles : plafonné par le maximum de l'espèce et par les points d'attributs restants.
                const max = bounds
                  ? Math.min(limits?.[a].max ?? Infinity, value + Math.max(0, bounds.attributesLeft))
                  : undefined;
                const invalid = !!issueFor(`attributes.${a}`);
                return (
                  <div key={a} className={cn("flex flex-col items-center gap-2 rounded-xl border p-3", invalid && "border-destructive/60 bg-destructive/5")}>
                    <span className="text-sm font-medium">{ATTRIBUTE_LABELS[a]}</span>
                    <NumberStepper value={value} max={max} invalid={invalid}
                      onChange={(v) => set({ attributes: { ...c.attributes, [a]: v } })} />
                    <span className="text-xs text-muted-foreground">{limits ? `${limits[a].min} – ${limits[a].max}` : " "}</span>
                  </div>
                );
              })}
              {isMonster && (
                <div className="flex flex-col items-center gap-2 rounded-xl border p-3">
                  <span className="text-sm font-medium">Armure naturelle</span>
                  <NumberStepper value={c.monster?.natural_armor ?? 0}
                    onChange={(v) => set({ monster: { traits: [], ...c.monster, natural_armor: v } })} />
                  <span className="text-xs text-muted-foreground">monstre</span>
                </div>
              )}
              {(!access || access.magic || (c.magic ?? 0) > 0) && <div className={cn("flex flex-col items-center gap-2 rounded-xl border border-dashed p-3",
                issueFor("magic") && "border-destructive/60 bg-destructive/5")}>
                <span className="text-sm font-medium">Magie</span>
                {strict ? (
                  <NumberStepper value={c.magic ?? 0} readOnly title="Rôles + PC restants" />
                ) : (
                  <NumberStepper value={c.magic ?? 0} onChange={(v) => set({ magic: v })} />
                )}
                <span className="text-xs text-muted-foreground">{rulesMode ? "rôles + PC" : " "}</span>
              </div>}
            </div>
          </Section>

          {/* Rôles */}
          {shown("roles") && <Section id="roles" action={<RulesLink page="roles" />} title="Rôles" icon={Shield} issues={issueCount("roles")}
            description={rulesMode && !creation.priorities?.roles ? "Choisis d'abord la priorité des rôles." : undefined}>
            <div className="flex flex-col gap-4">
              {(["primary", "secondary"] as const).map((k) => {
                const other = k === "primary" ? "secondary" : "primary";
                const canAdd = bounds ? (k === "primary" ? bounds.canAddPrimary : bounds.canAddSecondary) : true;
                return (
                  <div key={k} className="grid gap-2 sm:grid-cols-[8rem_1fr] sm:items-center">
                    <span className="text-sm font-medium text-muted-foreground">{k === "primary" ? "Principaux" : "Secondaires"}</span>
                    <RolePicker rules={rules} rank={k} selected={c.roles?.[k] ?? []} taken={c.roles?.[other] ?? []} canAdd={canAdd}
                      onChange={(roles) => { setSyncRoles(true); set({ roles: { ...c.roles, [k]: roles } }); }} />
                  </div>
                );
              })}
              {rulesMode && isPC && (
                <RoleChoices rules={rules} creation={creation} report={report}
                  onChange={(patch) => { setSyncRoles(true); setCreation(patch); }} />
              )}
              {strict && isPC && id !== null && (report?.role_points_outdated || syncRoles) && (
                <Alert>
                  <CircleAlert />
                  <AlertTitle>Mise à jour des rôles</AlertTitle>
                  <AlertDescription className="flex flex-col gap-2">
                    {report?.role_points_outdated && (
                      <span>Les points enregistrés ne correspondent plus aux rôles (rôles, choix ou catalogue modifiés).</span>
                    )}
                    <Label className="flex items-center gap-2 font-normal">
                      <Checkbox checked={syncRoles} onCheckedChange={(v) => setSyncRoles(v === true)} />
                      Mettre à jour les rôles à l'enregistrement (recalculer les PCR)
                    </Label>
                  </AlertDescription>
                </Alert>
              )}
            </div>
          </Section>}

          {/* Compétences */}
          <Section id="competences" action={<RulesLink page="creation" section="groupes-de-competences" />} title="Compétences" icon={BookOpen} issues={issueCount("competences")}
            description={rulesMode
              ? `Points de groupe : ${report?.skill_group_points_spent ?? 0} / ${report?.skill_group_points_available ?? "?"}. Chaque niveau donne 2 PCP à répartir dans le groupe.`
              : undefined}>
            {/* Nouveau personnage ou mise à jour demandée : aperçu des PCR calculés ; sinon PCR enregistrés. */}
            <SkillsSection rules={rules} character={c} report={report} onChange={set} roleMana={floors.stats.mana ?? 0} access={access}
              pcrSource={id === null || syncRoles ? "computed" : "stored"} offRules={offRules} />
          </Section>

          {shown("connaissances") && <Section id="connaissances"action={<RulesLink page="creation" section="repartition-des-competences" />} title="Mana et connaissances" icon={Sparkles} issues={issueCount("connaissances")}>
            <KnowledgeAndMana character={c} onChange={set} knowledgeFloors={floors.knowledges}
              showMana={!access || access.magic || (c.mana?.max ?? 0) > 0}
              showKnowledges={!access || access.knowledges || Object.keys(c.knowledges ?? {}).length > 0}
              rules={strict ? {
                roleMana: floors.stats.mana ?? 0,
                // Part du mana des rôles qui vient des animaux totems (Cerf).
                totemMana: (report?.role_points?.totems ?? []).reduce(
                  (sum, t) => sum + (rules.catalogs.animaux_totems?.find((e) => e.label === t)?.mana ?? 0), 0),
                manaFromPool: (c.pools?.mana ?? 0) * rules.skill_pools.mana.per_point,
                traitMana: report?.trait_effects?.mana_bonus ?? 0,
                freeKnowledge: (c.pools?.connaissances ?? 0) * rules.skill_pools.connaissances.per_point
                  + (report?.role_points?.free_knowledge ?? 0),
              } : null} />
          </Section>}

          <Section id="ressources" action={<RulesLink page="langues" />} title="Ressources" icon={Gem} issues={issueCount("ressources")}
            description="Sorts, langues, bottes, dieux, compagnons… : chaque ressource donne accès à des choix.">
            <ResourcesSection rules={rules} character={c} rulesMode={strict} imposed={floors.imposed}
              forbidden={access?.forbidden_resources ?? []}
              onChange={(patch) => {
                // Les animaux totems (bonus comptés en PCR, mana du Cerf...) et la Piété (Absorption
                // avec Incompétent !) changent ce que donnent les rôles : on recalcule, comme pour les rôles.
                const totems = (s?: CharacterInput["selections"]) => JSON.stringify(s?.animaux_totems ?? []);
                if ((patch.selections && totems(patch.selections) !== totems(c.selections))
                  || (patch.resources && (patch.resources.piete ?? 0) !== (c.resources?.piete ?? 0))) {
                  setSyncRoles(true);
                }
                set(patch);
              }} />
          </Section>

          <Section id="equipement" action={<RulesLink page="creation" section="pc-restants-et-traits" />} title="Équipement et relations" icon={Backpack} issues={issueCount("equipement")}>
            <div className="flex flex-col gap-4">
              {rulesMode && (
                <Field label="Sous dépensés" hint={`Budget : ${report?.money_available ?? 0} sous (priorité « Sous »).`}>
                  <NumberStepper value={creation.money_spent ?? 0} className="w-32"
                    max={!strict ? undefined : report?.money_available ?? (creation.priorities?.money ? rules.priorities[creation.priorities.money].money : 0)}
                    onChange={(v) => setCreation({ money_spent: v })} />
                </Field>
              )}
              <RelationsField relations={c.relations ?? []} bought={strict ? creation.extra_pc?.relations ?? 0 : null}
                invalid={!!issueFor("relations")} onChange={(relations) => set({ relations })} />
              <Field label="Notes">
                <Textarea rows={4} value={c.notes ?? ""} placeholder="Histoire, équipement, apparence…"
                  onChange={(e) => set({ notes: e.target.value })} />
              </Field>
            </div>
          </Section>
        </div>

        {/* Panneau latéral */}
        <aside className="flex flex-col gap-4 @4xl/main:sticky @4xl/main:top-20">
          <Card size="sm">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                {!report ? <Loader2 className="size-4 animate-spin" />
                  : report.valid ? <CircleCheck className="size-4 text-success" />
                  : <CircleAlert className="size-4 text-warning" />}
                {!report ? "Vérification…" : report.valid ? (report.rules_checked ? "Personnage valide" : "Fiche cohérente") : `${issues.length} point(s) à compléter`}
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-1">
              {sections.map((s) => {
                const n = issueCount(s.id);
                return (
                  <button key={s.id} type="button" onClick={() => scrollTo(s.id)}
                    className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted">
                    <s.icon className="size-4 text-muted-foreground" />
                    <span className="flex-1">{s.title}</span>
                    {n > 0 ? <Badge variant="destructive">{n}</Badge> : report && <CircleCheck className="size-3.5 text-success" />}
                  </button>
                );
              })}
            </CardContent>
          </Card>

          {gauges.length > 0 && (
            <Card size="sm">
              <CardHeader><CardTitle>Budget</CardTitle></CardHeader>
              <CardContent className="flex flex-col gap-3">
                {gauges.map((g) => (
                  <div key={g.label} className="flex flex-col gap-1">
                    <div className="flex justify-between text-xs">
                      <span>{g.label}</span>
                      <span className={cn("tabular-nums", g.total != null && g.spent > g.total ? "text-destructive" : "text-muted-foreground")}>
                        {g.spent} / {g.total ?? "?"}
                      </span>
                    </div>
                    <Progress value={g.total ? Math.min(100, (g.spent / g.total) * 100) : 0} />
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          {issues.length > 0 && (
            <Card size="sm">
              <CardHeader><CardTitle>À compléter</CardTitle></CardHeader>
              <CardContent>
                <ul className="flex max-h-80 flex-col gap-1 overflow-y-auto text-sm">
                  {issues.map((i) => (
                    <li key={i.field + i.message}>
                      <button type="button" onClick={() => scrollTo(sectionOf(i.field))}
                        className="w-full rounded-md px-2 py-1 text-left text-muted-foreground hover:bg-muted hover:text-foreground">
                        {i.message}
                      </button>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
          {report && !report.rules_checked && (
            <p className="px-1 text-xs text-muted-foreground">Création libre : les règles de création ne sont pas vérifiées.</p>
          )}
          {rulesMode && offRules && (
            <p className="px-1 text-xs text-muted-foreground">
              Hors règles : limites et valeurs des rôles ne sont pas imposées, les points signalés sont indicatifs.
              Le personnage sera marqué « hors règles ».
            </p>
          )}
        </aside>
      </div>

      {/* Téléphone : le panneau latéral passe en bas de page ; cette barre garde sous la main le budget, l'état
          (menu des sections) et l'enregistrement. */}
      <div className="sticky bottom-0 z-40 -mx-4 -mb-6 flex flex-col gap-1.5 border-t bg-background/95 px-4 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] backdrop-blur @4xl/main:hidden print:hidden">
        {gauges.length > 0 && (
          <div className="flex justify-between gap-2 text-[0.7rem] tabular-nums text-muted-foreground">
            {gauges.map((g) => (
              <span key={g.label} title={g.label}
                className={cn(g.total != null && g.spent > g.total && "font-semibold text-destructive",
                  g.total != null && g.spent === g.total && "text-success")}>
                {g.short} {g.spent}/{g.total ?? "?"}
              </span>
            ))}
          </div>
        )}
        <div className="flex gap-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="outline" className="min-w-0 flex-1 justify-start">
                {!report ? <Loader2 className="animate-spin" data-icon="inline-start" />
                  : report.valid ? <CircleCheck className="text-success" data-icon="inline-start" />
                  : <CircleAlert className="text-warning" data-icon="inline-start" />}
                <span className="truncate">{!report ? "Vérification…" : report.valid ? "Valide" : `${issues.length} à compléter`}</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="start" className="w-64">
              {sections.map((s) => {
                const n = issueCount(s.id);
                return (
                  <DropdownMenuItem key={s.id} onSelect={() => scrollTo(s.id)}>
                    <s.icon /><span className="flex-1">{s.title}</span>
                    {n > 0 ? <Badge variant="destructive">{n}</Badge> : report && <CircleCheck className="text-success" />}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button type="submit" className="flex-1" disabled={saving}>
            {saving ? <Loader2 className="animate-spin" data-icon="inline-start" /> : <Save data-icon="inline-start" />}
            Enregistrer
          </Button>
        </div>
      </div>
    </form>
  );
}
