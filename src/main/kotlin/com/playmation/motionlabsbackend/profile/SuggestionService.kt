package com.playmation.motionlabsbackend.profile

import com.playmation.motionlabsbackend.account.Account
import com.playmation.motionlabsbackend.account.AccountRepository
import com.playmation.motionlabsbackend.account.AccountStatus
import com.playmation.motionlabsbackend.account.avatarPath
import com.playmation.motionlabsbackend.auth.PortalPrincipal
import com.playmation.motionlabsbackend.catalog.PackageStatus
import com.playmation.motionlabsbackend.catalog.StarterClips
import com.playmation.motionlabsbackend.format.AwclipSchema
import com.playmation.motionlabsbackend.messages.BlockService
import jakarta.persistence.EntityManager
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import java.util.UUID

/**
 * Eine Person, der man folgen koennte.
 *
 * `reason` ist ein festes Wort, den Satz macht die Seite:
 * `follows-you` (folgt mir, ich ihr nicht), `followed-by` (Leute, denen ich
 * folge, folgen ihr - `via` nennt einen davon, `mutuals` wie viele),
 * `you-used` (ich habe Clips von ihr geholt), `you-liked` (ich habe Clips von
 * ihr geliked), `likes-your-clips` (sie liked meine Clips), `popular` (teilt
 * viel - der Rest, wenn die eigenen Spuren nicht reichen).
 */
data class Suggestion(
    val handle: String,
    val displayName: String,
    val avatarUrl: String?,
    val reason: String,
    val via: String?,
    val mutuals: Int,
    /** Oeffentliche Clips im Katalog. */
    val clips: Long,
    val followers: Long,
)

/**
 * "People you may know" - wie die Freundesvorschlaege bei Discord, nur dass
 * das Portal keine Freunde kennt, sondern Folgen. Folgen ist hier ohnehin
 * das Vertrauenszeichen: wer mir folgt, darf mir ohne Anfrage schreiben
 * (MessageService).
 *
 * WORAUS. Nur aus Dingen, die die fragende Person ohnehin sehen kann oder
 * selbst getan hat - ein Vorschlag darf nichts verraten:
 * - wer mir folgt und wem meine Gefolgten folgen: Folgerlisten stehen
 *   oeffentlich auf jedem Profil;
 * - wessen Clips ich geholt oder geliked habe: meine eigenen Schritte;
 * - wer meine Clips liked: das sagt mir schon die Glocke, mit Namen.
 * Wer MEINE Clips geholt hat, bleibt dagegen draussen: das sieht der
 * Besitzer nur als Zahl, und ein Vorschlag "nutzt deine Clips" waere genau
 * der Name zu dieser Zahl.
 *
 * WER NICHT. Ich selbst, wem ich schon folge, wer mit mir auf Sperre steht
 * (egal wer wen), gesperrte und geschlossene Konten, und @starter-clips - das
 * ist ein Regal, keine Person.
 *
 * Weggeklickte Vorschlaege merkt sich die Workbench selbst; der Server
 * speichert dafuer nichts.
 *
 * Kosten: acht kleine Abfragen je Aufruf, keine davon ueber die ganze
 * Tabelle ausser der Rangliste der Teilenden (gruppiert, begrenzt).
 */
@Service
class SuggestionService(
    private val em: EntityManager,
    private val accounts: AccountRepository,
    private val follows: AccountFollowRepository,
    private val blocks: BlockService,
) {
    @Transactional(readOnly = true)
    fun suggest(principal: PortalPrincipal, limit: Int): List<Suggestion> {
        val me = principal.accountId
        val want = limit.coerceIn(1, MAX_LIMIT)

        val following = ids("select f.followeeId from AccountFollow f where f.followerId = :me order by f.createdAt desc", me).toSet()
        val candidates = HashMap<UUID, Candidate>()
        fun at(id: UUID) = candidates.getOrPut(id) { Candidate(id) }

        // ── Folgt mir ──
        for (id in follows.followerIdsOf(me))
            at(id).add(6.0, "follows-you")

        // ── Wem meine Gefolgten folgen ──
        if (following.isNotEmpty()) {
            val viaOf = HashMap<UUID, MutableList<UUID>>()
            em.createQuery("select f.followerId, f.followeeId from AccountFollow f where f.followerId in :ids", Array<Any>::class.java)
                .setParameter("ids", following.take(MAX_FOLLOWING_SCANNED))
                .resultList
                .forEach { row -> viaOf.getOrPut(row[1] as UUID) { ArrayList() }.add(row[0] as UUID) }
            for ((id, via) in viaOf) {
                val c = at(id)
                c.mutuals = via.size
                c.via = via.first()
                c.add(1.5 * minOf(via.size, 6), "followed-by")
            }
        }

        // ── Meine eigenen Spuren und die Herzen an meinen Clips ──
        counts("select p.ownerId, count(u) from PackageUnlock u, AnimationPackage p " +
            "where p.id = u.packageId and u.accountId = :me group by p.ownerId", me)
            .forEach { (id, n) -> at(id).add(3.0 + 0.5 * minOf(n, 5), "you-used") }
        counts("select p.ownerId, count(l) from PackageLike l, AnimationPackage p " +
            "where p.id = l.packageId and l.accountId = :me group by p.ownerId", me)
            .forEach { (id, n) -> at(id).add(2.0 + 0.4 * minOf(n, 5), "you-liked") }
        counts("select l.accountId, count(l) from PackageLike l, AnimationPackage p " +
            "where p.id = l.packageId and p.ownerId = :me group by l.accountId", me)
            .forEach { (id, n) -> at(id).add(2.0 + 0.4 * minOf(n, 5), "likes-your-clips") }

        // ── Wer viel teilt - fuellt auf, wo die Spuren nicht reichen ──
        val shared = em.createQuery("select p.ownerId, count(p) from AnimationPackage p " +
            "where p.status = :published and p.license = :public group by p.ownerId order by count(p) desc", Array<Any>::class.java)
            .setParameter("published", PackageStatus.PUBLISHED)
            .setParameter("public", AwclipSchema.LICENSE_PUBLIC)
            .setMaxResults(POPULAR_SCANNED)
            .resultList
            .associate { (it[0] as UUID) to (it[1] as Long) }
        for ((id, n) in shared)
            at(id).add(0.5 + 0.05 * minOf(n, 20), "popular")

        // ── Wer nicht ──
        candidates.remove(me)
        candidates.remove(StarterClips.ACCOUNT_ID)
        following.forEach(candidates::remove)
        blocks.blockedEitherWay(me, candidates.keys).forEach(candidates::remove)
        if (candidates.isEmpty()) return emptyList()

        val people = accounts.findAllById(candidates.keys)
            .filter { it.status != AccountStatus.BANNED && it.handle != null }
            .associateBy { it.id }

        val ranked = candidates.values
            .filter { it.id in people }
            .sortedWith(compareByDescending<Candidate> { it.score }
                .thenByDescending { people[it.id]!!.followerCount }
                .thenBy { people[it.id]!!.displayName.lowercase() })
            .take(want)

        val viaNames = accounts.findAllById(ranked.mapNotNull { it.via }.toSet()).associate { it.id to it.displayName }
        val clips = clipCounts(ranked.map { it.id }, shared)

        return ranked.map { c ->
            val account: Account = people.getValue(c.id)
            Suggestion(
                handle = account.handle!!,
                displayName = account.displayName,
                avatarUrl = account.avatarPath(),
                reason = c.reason,
                via = if (c.reason == "followed-by") c.via?.let(viaNames::get) else null,
                mutuals = c.mutuals,
                clips = clips[c.id] ?: 0L,
                followers = account.followerCount,
            )
        }
    }

    private class Candidate(val id: UUID) {
        var score = 0.0
        var reason = "popular"
        private var strongest = 0.0
        var via: UUID? = null
        var mutuals = 0

        /** Der Grund ist die staerkste einzelne Spur, nicht die letzte. */
        fun add(points: Double, why: String) {
            score += points
            if (points > strongest) {
                strongest = points
                reason = why
            }
        }
    }

    private fun ids(jpql: String, me: UUID): List<UUID> =
        em.createQuery(jpql, UUID::class.java).setParameter("me", me).resultList

    private fun counts(jpql: String, me: UUID): List<Pair<UUID, Long>> =
        em.createQuery(jpql, Array<Any>::class.java).setParameter("me", me).resultList
            .map { (it[0] as UUID) to (it[1] as Long) }

    /** Oeffentliche Clips der Gezeigten - was die Rangliste schon weiss, wird nicht nochmal gezaehlt. */
    private fun clipCounts(ids: List<UUID>, known: Map<UUID, Long>): Map<UUID, Long> {
        val missing = ids.filter { it !in known }
        if (missing.isEmpty()) return known
        val more = em.createQuery("select p.ownerId, count(p) from AnimationPackage p " +
            "where p.status = :published and p.license = :public and p.ownerId in :ids group by p.ownerId", Array<Any>::class.java)
            .setParameter("published", PackageStatus.PUBLISHED)
            .setParameter("public", AwclipSchema.LICENSE_PUBLIC)
            .setParameter("ids", missing)
            .resultList
            .associate { (it[0] as UUID) to (it[1] as Long) }
        return known + more
    }

    companion object {
        const val DEFAULT_LIMIT = 12
        const val MAX_LIMIT = 30
        /** Wer mehr Leuten folgt, bekommt die Freunde der zuletzt Gefolgten - die Abfrage bleibt klein. */
        const val MAX_FOLLOWING_SCANNED = 200
        const val POPULAR_SCANNED = 40
    }
}
