package com.playmation.motionlabsbackend.catalog

import com.playmation.motionlabsbackend.auth.PortalPrincipal
import com.playmation.motionlabsbackend.auth.portalPrincipal
import com.playmation.motionlabsbackend.format.AwclipSchema
import org.springframework.security.core.Authentication
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import java.time.Instant
import java.util.Locale
import java.util.UUID

/**
 * Die Arten von Bewegung - die Regale der Wand - und die Regel, welches
 * Schlagwort eines Clips seine BEWEGUNG nennt.
 *
 * EINE FESTE, KURZE LISTE. Schlagworte erfindet jeder Upload neu, Regale
 * duerfen das nicht: sieben Ueberschriften, die bleiben, sind eine Ordnung;
 * vierzig, die wachsen, sind die Schlagwortleiste noch einmal.
 *
 * Die Woerter sind bewusst ENGER als [TagVocabulary]: dort heisst `reaction`
 * `hit-reaction`, weil ein Clipname `GetHit_Reaction` so gemeint ist - hier
 * wuerde dasselbe Wort "Hands on Head, Disbelief" (reaction, gesture) in den
 * Kampf sortieren. Verglichen wird ueber [TagText.key], also zaehlen
 * `walking` und `walks` wie `walk`.
 */
object MotionKinds {
    data class Kind(val id: String, val title: String, val words: Set<String>)

    const val OTHER = "other"

    val all: List<Kind> = listOf(
        Kind("locomotion", "Locomotion", setOf(
            "locomotion", "walk", "run", "sprint", "jog", "crouch", "sneak", "stealth", "crawl", "climb",
            "swim", "fly", "jump", "hop", "leap", "fall", "land", "turn", "strafe", "roll")),
        Kind("idle", "Idle", setOf("idle", "breathe")),
        Kind("combat", "Combat", setOf(
            "combat", "fight", "battle", "attack", "punch", "jab", "kick", "slash", "stab", "block", "parry",
            "hit-reaction", "hit", "hurt", "death", "die", "dying", "dead", "cast", "spell", "shoot", "aim",
            "reload", "dodge", "evade", "sword", "melee", "weapon", "gun", "rifle", "pistol")),
        Kind("gestures", "Gestures and emotes", setOf(
            "gesture", "emote", "wave", "talk", "speak", "cheer", "celebrate", "clap", "point", "nod",
            "salute", "greet", "taunt", "laugh", "cry", "shrug")),
        Kind("interaction", "Interaction", setOf(
            "interaction", "interact", "pickup", "pick", "sit", "push", "pull", "carry", "throw", "toss",
            "grab", "drink", "eat")),
        Kind("dance", "Dance", setOf("dance")),
        Kind(OTHER, "More", emptySet()),
    )

    private val byId: Map<String, Kind> = all.associateBy { it.id }

    private val kindByKey: Map<String, String> = buildMap {
        for (kind in all) for (word in kind.words) putIfAbsent(TagText.key(word), kind.id)
    }

    /**
     * Woerter, die eine ART oder eine FORM nennen, keine Bewegung: zwei Clips,
     * die beide mit `gesture` anfangen, sind deshalb nicht dieselbe Geste, und
     * `loop` sagt, wie etwas laeuft, nicht was. Sie zaehlen fuers Regal
     * ([kindOf]), aber nie als Name des Stapels ([motionTag]).
     */
    private val GENERIC: Set<String> = setOf(
        "locomotion", "combat", "fight", "battle", "gesture", "emote", "interaction", "interact",
        "loop", "cycle", "in-place", "inplace", "root-motion", "rootmotion", "humanoid", "animation",
    ).map { TagText.key(it) }.toSet()

    fun kind(id: String?): Kind? = id?.trim()?.lowercase(Locale.ROOT)?.let(byId::get)

    fun title(id: String): String = byId[id]?.title ?: byId.getValue(OTHER).title

    /**
     * Das Regal eines Clips: das erste seiner Schlagworte, das eine Art nennt.
     * Erst das ganze Schlagwort (`hit-reaction`), dann seine Teile
     * (`walk-cycle` -> `walk`, `sword-attack` -> `sword`).
     */
    fun kindOf(tags: List<String>): String {
        for (tag in tags) {
            kindByKey[TagText.key(tag)]?.let { return it }
            if (tag.contains('-')) for (part in tag.split('-')) kindByKey[TagText.key(part)]?.let { return it }
        }
        return OTHER
    }

    /** Das Schlagwort, das die Bewegung nennt: das erste, das nicht [GENERIC] ist. */
    fun motionTag(tags: List<String>): String? = tags.firstOrNull { TagText.key(it) !in GENERIC }

    /**
     * Unter welchem Schluessel gefaltet wird. Ueber das Grundwort, wo es eines
     * gibt (`celebrate` und `cheer` sind ein Stapel), sonst ueber die
     * Wortwurzel (`waving` und `wave`).
     */
    fun keyOf(tag: String): String = TagVocabulary.resolve(tag) ?: TagText.key(tag)

    /** `come-here` -> `Come Here` - dieselbe Regel wie `Seo.tagLabel`. */
    fun label(tag: String): String =
        tag.split('-', '_', ' ').filter { it.isNotBlank() }
            .joinToString(" ") { word -> word.replaceFirstChar { it.titlecase(Locale.ROOT) } }
}

/** Ein Stapel auf der Wand: dieselbe Bewegung in mehreren Fassungen. */
data class MotionSummary(
    val kind: String,
    val key: String,
    /** Wie die meisten ihrer Clips sie nennen. */
    val title: String,
    /** Alle Fassungen - auch die, die in einem Pack liegen. */
    val clips: Int,
    val creators: Int,
    /** Die meistbenutzte Fassung laeuft als Deckel. */
    val cover: PackageSummary,
    /** Die juengste Fassung - danach sortiert "Newest", und daran haengt "New". */
    val createdAt: Instant,
)

/** Ein Regal der Startseite: eine Art, ihre ersten Karten, und wie viele es gibt. */
data class Shelf(val kind: String, val title: String, val total: Int, val items: List<CatalogEntry>)

data class ShelfList(val shelves: List<Shelf>)

/** Wohin ein Clip mit diesen Schlagworten kaeme - fuer das Schlagwortfeld beim Teilen. */
data class MotionHint(
    val kind: String,
    val kindTitle: String,
    /** null, wenn kein Schlagwort eine Bewegung nennt - der Clip stuende allein. */
    val key: String?,
    /** Das Schlagwort, das sie nennt - das Feld hebt seinen Chip hervor. */
    val tag: String?,
    val title: String?,
    /** Wie viele Clips dort schon liegen. 0 = er eroeffnet einen neuen Stapel. */
    val clips: Int,
)

/**
 * Die gefaltete Wand (2026-12-07): EINE KARTE JE BEWEGUNG statt einer je Clip.
 *
 * WARUM. Mit jedem Upload wuchs die Wand um eine Karte, gleich ob er etwas
 * Neues brachte oder die zwanzigste Fassung von "Stop". Die Fassungen standen
 * nach Datum verstreut, und wer eine Bewegung suchte, fand sie fuenfmal an
 * fuenf Stellen. Gefaltet liegen sie aufeinander - die Wand waechst mit der
 * Zahl der BEWEGUNGEN, und ein Klick auf den Stapel legt die Fassungen
 * nebeneinander.
 *
 * WONACH GEFALTET WIRD: nach dem Schlagwort, das die Bewegung nennt
 * ([MotionKinds.motionTag]), innerhalb ihrer Art. Die Art gehoert zum
 * Schluessel, weil `stop` als Geste und `stop` aus dem Lauf zwei Bewegungen
 * sind. Ein Clip ohne erkennbare Art schliesst sich dem Stapel an, der seinen
 * Schluessel schon traegt - wer nur `stop` schreibt, meint fast immer den, den
 * es gibt.
 *
 * PACKS BLEIBEN, WAS SIE SIND: eine Karte, und ihre Clips stehen nicht einzeln
 * daneben ([CatalogWall]). Sie ZAEHLEN aber als Fassungen mit und stehen auf
 * der Seite der Bewegung - "alle Fassungen von Idle" ohne die aus den Packs
 * waere gelogen. Einen Stapel auf der Wand gibt es erst, wenn mindestens eine
 * Fassung frei liegt; sonst zeigte er, was der Pack daneben schon zeigt.
 *
 * NUR, WER DANACH FRAGT. `/api/v1/catalog` faltet erst mit `fold=motion`, `kind`
 * oder `motion`. Die Workbench liest dieselbe Adresse und kennt nur `clip` und
 * `pack` - ein dritter Platz-Typ ohne Ansage waere fuer sie eine Luecke.
 *
 * Gefaltet wird im Speicher, aus derselben Liste und derselben Minute wie die
 * Schlagwortzaehlung ([CatalogOverviewService.listed]) - eine Abfrage je
 * Minute, nicht je Besucher. Die KARTEN kommen frisch aus der Datenbank, und
 * nur fuer die Plaetze der Seite: ein eben versteckter Clip steht deshalb nie
 * als Karte da, auch wenn sein Stapel ihn bis zu einer Minute lang mitzaehlt.
 */
@Service
class MotionWall(
    private val overview: CatalogOverviewService,
    private val catalog: CatalogService,
    private val packs: PackService,
    private val packages: AnimationPackageRepository,
) {
    companion object {
        /** Karten je Regal. Die Seite zeigt davon zwei Reihen (app.css, `.shelf`). */
        const val SHELF_SIZE = 12
    }

    /**
     * Eine Bewegung mit allen ihren Fassungen.
     *
     * @param tag wie die meisten ihrer Clips sie schreiben - null beim Clip
     *   ohne Bewegungswort, der sein eigener Stapel ist.
     */
    class Motion(val kind: String, val key: String, val tag: String?, val members: List<ListedClip>) {
        val title: String = tag?.let(MotionKinds::label).orEmpty()

        /** Was frei auf der Wand liegt - nur daraus entstehen Deckel und Platz. */
        val unpacked: List<ListedClip> = members.filter { !it.packed }
        val face: ListedClip? = unpacked.maxWithOrNull(BEST)
        val newest: Instant? = unpacked.maxOfOrNull { it.createdAt }
        val creators: Int = members.map { it.ownerId }.toSet().size

        private companion object {
            /** Benutzt vor gemocht vor neu - dieselbe Rangfolge wie "Most used". */
            val BEST: Comparator<ListedClip> =
                compareBy<ListedClip> { it.takes }.thenBy { it.likes }.thenBy { it.createdAt }.thenBy { it.id }
        }
    }

    private class Index(val source: List<ListedClip>, val motions: Map<String, Motion>)

    @Volatile private var index: Index? = null

    private fun id(kind: String, key: String) = "$kind/$key"

    private fun index(): Index {
        val source = overview.listed()
        index?.let { if (it.source === source) return it }

        class Placed(val clip: ListedClip, val kind: String, val key: String, val tag: String?)

        val placed = source.map { clip ->
            val tag = MotionKinds.motionTag(clip.tags)
            //  Ohne Bewegungswort faltet nichts: der Clip ist sein eigener Stapel.
            Placed(clip, MotionKinds.kindOf(clip.tags), tag?.let(MotionKinds::keyOf) ?: "clip-${clip.id}", tag)
        }

        //  Wer keine Art nennt, schliesst sich an - aber nur, wenn es GENAU
        //  einen Stapel mit seinem Schluessel gibt. Bei zweien raet niemand.
        val kindsOfKey = placed.filter { it.kind != MotionKinds.OTHER }
            .groupBy({ it.key }, { it.kind }).mapValues { it.value.toSet() }

        val grouped = LinkedHashMap<String, MutableList<Placed>>()
        for (entry in placed) {
            val kind = if (entry.kind == MotionKinds.OTHER)
                kindsOfKey[entry.key]?.singleOrNull() ?: MotionKinds.OTHER
            else entry.kind
            grouped.getOrPut(id(kind, entry.key)) { ArrayList() } += Placed(entry.clip, kind, entry.key, entry.tag)
        }

        val motions = grouped.mapValues { (_, members) ->
            //  Der Name ist die haeufigste Schreibweise, bei Gleichstand die
            //  erste im Alphabet - sonst wechselt er mit jedem Neuladen.
            val spelling = members.mapNotNull { it.tag }.groupingBy { it }.eachCount().entries
                .sortedWith(compareByDescending<Map.Entry<String, Int>> { it.value }.thenBy { it.key })
                .firstOrNull()?.key
            Motion(members.first().kind, members.first().key, spelling, members.map { it.clip })
        }

        return Index(source, motions).also { index = it }
    }

    // ── Plaetze ──────────────────────────────────────────────────────────

    private sealed interface Row {
        val kind: String
        val key: WallKey
        /** Entscheidet bei Gleichstand, damit "Load more" keinen Platz zweimal bringt. */
        val tie: String
    }

    private class MotionRow(val motion: Motion) : Row {
        override val kind get() = motion.kind
        override val key = WallKey(motion.face!!.takes, motion.face.likes, motion.newest!!)
        override val tie = "m:" + motion.face!!.id
    }

    private class PackRow(val pack: PackSummary, override val kind: String) : Row {
        override val key = WallKey(pack.downloads, pack.likes, pack.createdAt)
        override val tie = "p:" + pack.slug
    }

    private fun rows(principal: PortalPrincipal?, sort: String?, kind: String? = null): List<Row> {
        val order = wallOrder(sort)
        val motions = index().motions.values.filter { it.face != null }.map { MotionRow(it) }
        //  Das Regal eines Packs: die Art seiner haeufigsten Schlagworte.
        val packRows = packs.matching(null, null, null, principal).map { PackRow(it, MotionKinds.kindOf(it.tags)) }
        return (motions + packRows)
            .filter { kind == null || it.kind == kind }
            .sortedWith(Comparator<Row> { a, b -> order.compare(a.key, b.key) }.thenBy { it.tie })
    }

    /** Karten zu Clip-Kennungen - nur, was der Katalog gerade zeigt. */
    private fun cards(ids: List<UUID>, principal: PortalPrincipal?): Map<UUID, PackageSummary> {
        if (ids.isEmpty()) return emptyMap()
        val found = packages.findAllById(ids)
            .filter { it.status == PackageStatus.PUBLISHED && it.license == AwclipSchema.LICENSE_PUBLIC }
        val bySlug = catalog.cardsFor(found, principal).associateBy { it.slug }
        return found.mapNotNull { pkg -> bySlug[pkg.slug]?.let { pkg.id to it } }.toMap()
    }

    private fun entries(rows: List<Row>, principal: PortalPrincipal?): List<Pair<Row, CatalogEntry>> {
        val covers = cards(rows.filterIsInstance<MotionRow>().map { it.motion.face!!.id }, principal)
        return rows.mapNotNull { row ->
            when (row) {
                is PackRow -> row to CatalogEntry("pack", pack = row.pack)
                is MotionRow -> {
                    val motion = row.motion
                    val cover = covers[motion.face!!.id] ?: return@mapNotNull null
                    //  Eine einzelne Fassung ist ein Clip, kein Stapel.
                    row to if (motion.members.size == 1) CatalogEntry("clip", clip = cover)
                    else CatalogEntry("motion", motion = MotionSummary(motion.kind, motion.key, motion.title,
                        motion.members.size, motion.creators, cover, motion.newest!!))
                }
            }
        }
    }

    // ── Ansichten ────────────────────────────────────────────────────────

    /** Die gefaltete Wand, seitenweise - alles oder eine Art. */
    @Transactional(readOnly = true)
    fun folded(kind: String?, sort: String?, page: Int, size: Int, principal: PortalPrincipal?): CatalogPage {
        val all = rows(principal, sort, kind?.let { MotionKinds.kind(it)?.id ?: "-" })
        val slice = all.drop(page * size).take(size)
        return CatalogPage(entries(slice, principal).map { it.second }, page, size, all.size.toLong(),
            all.count { it is MotionRow }.toLong(), all.count { it is PackRow }.toLong())
    }

    /** Die Startseite: je Art ein Regal mit seinen ersten Karten. Leere Arten fehlen. */
    @Transactional(readOnly = true)
    fun shelves(sort: String?, principal: PortalPrincipal?, perShelf: Int = SHELF_SIZE): ShelfList {
        val byKind = rows(principal, sort).groupBy { it.kind }
        val picked = MotionKinds.all.mapNotNull { kind -> byKind[kind.id]?.let { kind to it } }

        //  EINE Runde Karten fuer alle Regale zusammen, nicht eine je Regal.
        val built = entries(picked.flatMap { it.second.take(perShelf) }, principal).toMap()

        return ShelfList(picked.mapNotNull { (kind, rows) ->
            val items = rows.take(perShelf).mapNotNull { built[it] }
            if (items.isEmpty()) null else Shelf(kind.id, kind.title, rows.size, items)
        })
    }

    /** Eine Bewegung, oder null. Ohne Art: der groesste Stapel mit diesem Schluessel. */
    fun find(kind: String?, key: String?): Motion? {
        val wanted = key?.trim()?.lowercase(Locale.ROOT)?.takeIf { it.isNotEmpty() } ?: return null
        val motions = index().motions
        MotionKinds.kind(kind)?.let { return motions[id(it.id, wanted)] }
        return motions.values.filter { it.key == wanted }.maxByOrNull { it.members.size }
    }

    /** Alle Fassungen einer Bewegung, einzeln - auch die aus Packs. */
    @Transactional(readOnly = true)
    fun members(kind: String?, key: String?, sort: String?, page: Int, size: Int,
                principal: PortalPrincipal?): CatalogPage {
        val motion = find(kind, key) ?: return CatalogPage(emptyList(), page, size, 0, 0, 0)
        val order = wallOrder(sort)
        val sorted = motion.members.sortedWith(
            Comparator<ListedClip> { a, b ->
                order.compare(WallKey(a.takes, a.likes, a.createdAt), WallKey(b.takes, b.likes, b.createdAt))
            }.thenBy { it.id })
        val slice = sorted.drop(page * size).take(size)
        val cards = cards(slice.map { it.id }, principal)
        return CatalogPage(slice.mapNotNull { clip -> cards[clip.id]?.let { CatalogEntry("clip", clip = it) } },
            page, size, sorted.size.toLong(), sorted.size.toLong(), 0)
    }

    /** Wohin ein Clip mit diesen Schlagworten kaeme. */
    @Transactional(readOnly = true)
    fun hint(tags: List<String>): MotionHint {
        var kind = MotionKinds.kindOf(tags)
        val tag = MotionKinds.motionTag(tags)
            ?: return MotionHint(kind, MotionKinds.title(kind), null, null, null, 0)
        val key = MotionKinds.keyOf(tag)

        val motions = index().motions
        if (kind == MotionKinds.OTHER) {
            //  Dieselbe Anschlussregel wie beim Falten.
            motions.values.filter { it.key == key && it.kind != MotionKinds.OTHER }
                .singleOrNull()?.let { kind = it.kind }
        }
        val existing = motions[id(kind, key)]
        return MotionHint(kind, MotionKinds.title(kind), key, tag,
            existing?.title?.takeIf { it.isNotEmpty() } ?: MotionKinds.label(tag), existing?.members?.size ?: 0)
    }
}

/**
 * Die Regale der Startseite und die Auskunft fuers Schlagwortfeld. Die
 * gefaltete Wand selbst kommt ueber `/api/v1/catalog` ([CatalogWallController]).
 */
@RestController
@RequestMapping("/api/v1/catalog")
class MotionWallController(private val wall: MotionWall) {

    @GetMapping("/shelves")
    fun shelves(
        @RequestParam(required = false, defaultValue = "new") sort: String,
        authentication: Authentication?,
    ) = wall.shelves(sort, authentication.portalPrincipal())

    /** `tags` in der Reihenfolge des Felds, durch Kommas getrennt. */
    @GetMapping("/motion")
    fun hint(@RequestParam(required = false) tags: String?) =
        wall.hint(tags.orEmpty().split(',').mapNotNull { TagText.normalize(it) }.take(AwclipSchema.MAX_TAGS))
}
