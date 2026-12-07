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
     * ([kindOf]), aber nie als Bewegungswort ([motionTag]).
     */
    private val GENERIC: Set<String> = setOf(
        "locomotion", "combat", "fight", "battle", "gesture", "emote", "interaction", "interact",
        "loop", "cycle", "in-place", "inplace", "root-motion", "rootmotion", "humanoid", "animation",
    ).map { TagText.key(it) }.toSet()

    fun kind(id: String?): Kind? = id?.trim()?.lowercase(Locale.ROOT)?.let(byId::get)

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
     * Wann zwei Bewegungswoerter dasselbe meinen. Ueber das Grundwort, wo es
     * eines gibt (`celebrate` und `cheer`), sonst ueber die Wortwurzel
     * (`waving` und `wave`) - fuer das Regal eines Clips ohne Artwort.
     */
    fun keyOf(tag: String): String = TagVocabulary.resolve(tag) ?: TagText.key(tag)
}

/** Ein Regal der Startseite: eine Art, ihre ersten Karten, und wie viele es gibt. */
data class Shelf(val kind: String, val title: String, val total: Int, val items: List<CatalogEntry>)

data class ShelfList(val shelves: List<Shelf>)

/**
 * Die Wand in Regalen (2026-12-07): ohne Suche steht je Art ein Regal da,
 * und darin jeder Clip fuer sich - neben den Packs, die eine Karte bleiben.
 *
 * KEINE STAPEL MEHR. Am selben Tag lagen Clips mit demselben
 * Bewegungs-Schlagwort noch als EINE Karte aufeinander ("3 variants"), ein
 * Klick legte die Fassungen nebeneinander. Pablo war das eine Verschachtelung
 * zu viel - Packs reichen ihm. Was davon bleibt, ist die Regel, in
 * welches Regal ein Clip ohne eigenes Artwort kommt (siehe [index]).
 *
 * NUR, WER DANACH FRAGT. `/api/v1/catalog` ordnet erst mit `kind` nach
 * Regalen. Die Workbench bis 2.6.x liest dieselbe Adresse ohne `kind` und
 * bekommt die Wand wie immer.
 *
 * Geordnet wird im Speicher, aus derselben Liste und derselben Minute wie
 * die Schlagwortzaehlung ([CatalogOverviewService.listed]) - eine Abfrage je
 * Minute, nicht je Besucher. Die KARTEN kommen frisch aus der Datenbank, und
 * nur fuer die Plaetze der Seite: ein eben versteckter Clip steht deshalb nie
 * als Karte da, auch wenn sein Regal ihn bis zu einer Minute lang mitzaehlt.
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

    /** Ein frei liegender Clip und das Regal, in dem er steht. */
    private class Placed(val clip: ListedClip, val kind: String)

    private class Index(val source: List<ListedClip>, val placed: List<Placed>)

    @Volatile private var index: Index? = null

    /**
     * Jeder gelistete Clip, der nicht in einem Pack liegt, mit seinem Regal.
     *
     * Ein Clip ohne Artwort ("stop" allein) kaeme unter "More". Er schliesst
     * sich aber dem Regal an, in dem die anderen Clips mit seinem
     * Bewegungswort stehen - wenn es GENAU eines ist. Bei zweien raet niemand.
     */
    private fun index(): Index {
        val source = overview.listed()
        index?.let { if (it.source === source) return it }

        class Kinded(val clip: ListedClip, val kind: String, val key: String?)

        val kinded = source.map { clip ->
            Kinded(clip, MotionKinds.kindOf(clip.tags), MotionKinds.motionTag(clip.tags)?.let(MotionKinds::keyOf))
        }

        val kindsOfKey = kinded.filter { it.kind != MotionKinds.OTHER && it.key != null }
            .groupBy({ it.key!! }, { it.kind }).mapValues { it.value.toSet() }

        val placed = kinded.filter { !it.clip.packed }.map { entry ->
            val kind = if (entry.kind == MotionKinds.OTHER && entry.key != null)
                kindsOfKey[entry.key]?.singleOrNull() ?: MotionKinds.OTHER
            else entry.kind
            Placed(entry.clip, kind)
        }

        return Index(source, placed).also { index = it }
    }

    // ── Plaetze ──────────────────────────────────────────────────────────

    private sealed interface Row {
        val kind: String
        val key: WallKey
        /** Entscheidet bei Gleichstand, damit "Load more" keinen Platz zweimal bringt. */
        val tie: String
    }

    private class ClipRow(val clip: ListedClip, override val kind: String) : Row {
        override val key = WallKey(clip.takes, clip.likes, clip.createdAt)
        override val tie = "c:" + clip.id
    }

    private class PackRow(val pack: PackSummary, override val kind: String) : Row {
        override val key = WallKey(pack.downloads, pack.likes, pack.createdAt)
        override val tie = "p:" + pack.slug
    }

    private fun rows(principal: PortalPrincipal?, sort: String?, kind: String? = null): List<Row> {
        val order = wallOrder(sort)
        val clips = index().placed.map { ClipRow(it.clip, it.kind) }
        //  Das Regal eines Packs: die Art seiner haeufigsten Schlagworte.
        val packRows = packs.matching(null, null, null, principal).map { PackRow(it, MotionKinds.kindOf(it.tags)) }
        return (clips + packRows)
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
        val cards = cards(rows.filterIsInstance<ClipRow>().map { it.clip.id }, principal)
        return rows.mapNotNull { row ->
            when (row) {
                is PackRow -> row to CatalogEntry("pack", pack = row.pack)
                is ClipRow -> cards[row.clip.id]?.let { row to CatalogEntry("clip", clip = it) }
            }
        }
    }

    // ── Ansichten ────────────────────────────────────────────────────────

    /** Ein Regal aufgeschlagen, seitenweise. */
    @Transactional(readOnly = true)
    fun shelf(kind: String, sort: String?, page: Int, size: Int, principal: PortalPrincipal?): CatalogPage {
        val all = rows(principal, sort, MotionKinds.kind(kind)?.id ?: "-")
        val slice = all.drop(page * size).take(size)
        return CatalogPage(entries(slice, principal).map { it.second }, page, size, all.size.toLong(),
            all.count { it is ClipRow }.toLong(), all.count { it is PackRow }.toLong())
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

    //  HIER STANDEN find, members und hint: der aufgeschlagene Stapel
    //  (`?motion=`) und die Auskunft fuers Schlagwortfeld, in welchen Stapel
    //  ein Clip kaeme (`/api/v1/catalog/motion`). Mit den Stapeln raus.
}

/**
 * Die Regale der Startseite. Die Wand selbst kommt ueber `/api/v1/catalog`
 * ([CatalogWallController]).
 */
@RestController
@RequestMapping("/api/v1/catalog")
class MotionWallController(private val wall: MotionWall) {

    @GetMapping("/shelves")
    fun shelves(
        @RequestParam(required = false, defaultValue = "new") sort: String,
        authentication: Authentication?,
    ) = wall.shelves(sort, authentication.portalPrincipal())
}
