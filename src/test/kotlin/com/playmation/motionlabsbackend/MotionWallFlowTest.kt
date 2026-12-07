package com.playmation.motionlabsbackend

import com.playmation.motionlabsbackend.catalog.Declaration
import com.playmation.motionlabsbackend.catalog.MotionKinds
import com.playmation.motionlabsbackend.catalog.TagVocabulary
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc
import org.springframework.http.MediaType
import org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf
import org.springframework.test.context.ActiveProfiles
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.ResultActionsDsl
import org.springframework.test.web.servlet.get
import org.springframework.test.web.servlet.multipart
import org.springframework.test.web.servlet.post
import tools.jackson.databind.JsonNode
import tools.jackson.databind.json.JsonMapper
import java.io.ByteArrayOutputStream
import java.util.UUID
import java.util.zip.GZIPOutputStream
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * Die Wand in Regalen: die Startseite ordnet nach Art, und in jedem Regal
 * steht jeder Clip fuer sich, neben den Packs. Wer nicht danach fragt (die
 * Workbench), bekommt die Wand, wie sie war.
 *
 * Am 2026-12-07 lagen Clips derselben Bewegung hier noch einen Tag lang als
 * Stapel aufeinander - mit ihnen gingen die Tests dazu.
 */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
class MotionWallFlowTest {

    @Autowired lateinit var mvc: MockMvc

    private val json = JsonMapper.builder().build()

    // ── Hilfen ──────────────────────────────────────────────────────────

    private fun ResultActionsDsl.body(): JsonNode = json.readTree(andReturn().response.contentAsString)

    private fun unique() = UUID.randomUUID().toString().replace("-", "").take(8)

    /**
     * Ein Bewegungswort, das es nur in diesem Test gibt - alle Testklassen
     * teilen EINE Datenbank, und ein `wave` traefe die Clips der anderen.
     * Mit `x` am Ende, damit [com.playmation.motionlabsbackend.catalog.TagText.key]
     * nichts von der Zufallsfolge abschneidet.
     */
    private fun motionWord() = "lunge" + unique() + "x"

    private fun login(name: String): String =
        mvc.post("/api/v1/dev/login") {
            contentType = MediaType.APPLICATION_JSON
            content = """{"name":"$name"}"""
            with(csrf())
        }.andExpect { status { isOk() } }.body()["token"].asString()

    private fun awclip(title: String, tags: List<String>): ByteArray {
        val seed = java.util.concurrent.ThreadLocalRandom.current().nextDouble()
        val doc = """
            {"format":"awclip","version":1,
             "manifest":{"title":"$title","tags":[${tags.joinToString(",") { "\"$it\"" }}],"license":"CC0-1.0","rig":"humanoid","frameRate":30,"duration":1},
             "origin":"own",
             "curves":[{"attribute":"Head Nod Down-Up","keys":[[0,$seed,0,0],[1,0.25,0,0]]}],
             "preview":{"frameRate":15,"bones":["Hips","Spine"],"parents":[-1,0],"rest":[[0,1,0],[0,0.1,0]],
                        "hips":[[0,1,0]],"rotations":[[0,0,0,1,0,0,0,1]]}}
        """.trimIndent()
        val out = ByteArrayOutputStream()
        GZIPOutputStream(out).use { it.write(doc.toByteArray()) }
        return out.toByteArray()
    }

    private fun upload(token: String, title: String, vararg tags: String): String =
        mvc.multipart("/api/v1/packages") {
            file("file", awclip(title, tags.toList()))
            param("declarationText", Declaration.TEXT)
            param("declarationVersion", Declaration.VERSION.toString())
            param("declarationAccepted", "true")
            header("Authorization", "Bearer $token")
        }.andExpect { status { isCreated() } }.body()["slug"].asString()

    private fun createPack(token: String, title: String, clips: List<String>) =
        mvc.post("/api/v1/packs") {
            contentType = MediaType.APPLICATION_JSON
            content = json.writeValueAsString(mapOf("title" to title, "description" to "One set.", "clips" to clips))
            header("Authorization", "Bearer $token")
        }.andExpect { status { isCreated() } }.body()["slug"].asString()

    private fun wall(query: String) =
        mvc.get("/api/v1/catalog?$query").andExpect { status { isOk() } }.body()

    private fun shelves() =
        mvc.get("/api/v1/catalog/shelves").andExpect { status { isOk() } }.body()["shelves"]

    private fun JsonNode.clipSlugs(): List<String> =
        this["items"].filter { it["kind"].asString() == "clip" }.map { it["clip"]["slug"].asString() }

    private fun JsonNode.onlyClipsAndPacks() =
        this["items"].all { it["kind"].asString() in setOf("clip", "pack") }

    // ── Tests ───────────────────────────────────────────────────────────

    /** Zwei Leute teilen dieselbe Bewegung: im Regal stehen beide, jede als eigene Karte. */
    @Test
    fun `the same motion from two people stands on its shelf as two cards`() {
        val word = motionWord()
        val one = upload(login("fencer" + unique()), "Lunge, Short", word, "gesture")
        val two = upload(login("duelist" + unique()), "Lunge, Long", word, "gesture")

        val opened = wall("kind=gestures&size=50")
        assertTrue(opened.onlyClipsAndPacks(), "no stacks any more")
        assertTrue(opened.clipSlugs().containsAll(listOf(one, two)))

        val gestures = shelves().first { it["kind"].asString() == "gestures" }
        assertTrue(gestures.onlyClipsAndPacks())
        assertTrue(gestures.clipSlugs().containsAll(listOf(one, two)), "the newest stand first on their shelf")
    }

    /**
     * Die Workbench liest `/api/v1/catalog` ohne `kind` und kennt nur `clip`
     * und `pack` - fuer sie ist die Wand dieselbe wie vor den Regalen.
     */
    @Test
    fun `without asking for a shelf the wall is as before`() {
        val word = motionWord()
        val maker = login("plain" + unique())
        val one = upload(maker, "Plain One", word, "gesture")
        val two = upload(maker, "Plain Two", word, "gesture")

        val page = wall("size=50")
        assertTrue(page.onlyClipsAndPacks())
        assertTrue(page.clipSlugs().containsAll(listOf(one, two)), "both stand there one by one")
    }

    /** Ein Pack bleibt EINE Karte in seinem Regal; seine Clips stehen nicht noch einmal daneben. */
    @Test
    fun `a pack is one card on its shelf`() {
        val word = motionWord()
        val maker = login("packer" + unique())
        val a = upload(maker, "Packed A", word, "gesture")
        val b = upload(maker, "Packed B", word, "gesture")
        val packSlug = createPack(maker, "Lunge Pack " + unique(), listOf(a, b))

        val opened = wall("kind=gestures&size=50")
        assertTrue(opened["items"].any { it["kind"].asString() == "pack" && it["pack"]["slug"].asString() == packSlug })
        assertTrue(a !in opened.clipSlugs() && b !in opened.clipSlugs())
    }

    /**
     * Ein Clip, dessen Schlagworte keine Art nennen ("stop" allein), kaeme
     * unter "More". Stehen die anderen Clips mit seinem Bewegungswort in
     * genau EINEM Regal, stellt er sich dazu.
     */
    @Test
    fun `a clip without a kind joins the shelf of its motion`() {
        val word = motionWord()
        val maker = login("joiner" + unique())
        upload(maker, "Kinded", word, "gesture")
        val bare = upload(maker, "Bare", word)

        assertTrue(bare in wall("kind=gestures&size=50").clipSlugs())
        assertTrue(bare !in wall("kind=other&size=50").clipSlugs())

        //  Ein Wort, das nirgends eine Art hat, bleibt unter "More".
        val alone = upload(maker, "Alone", motionWord())
        assertTrue(alone in wall("kind=other&size=50").clipSlugs())
    }

    /** Die Startseite: ein Regal je Art, in fester Reihenfolge, und nur die, in denen etwas liegt. */
    @Test
    fun `the home shelves sort the wall by kind of motion`() {
        val word = motionWord()
        val maker = login("shelver" + unique())
        val stride = upload(maker, "Odd Stride", word, "walk")
        val swing = upload(maker, "Odd Swing", "swing" + unique() + "x", "sword")

        val shelves = shelves()
        val ids = shelves.map { it["kind"].asString() }
        assertEquals(MotionKinds.all.map { it.id }.filter { it in ids }, ids, "in the order of the kinds")
        assertTrue(shelves.all { it["items"].size() > 0 && it["total"].asInt() >= it["items"].size() })

        fun shelf(kind: String) = shelves.first { it["kind"].asString() == kind }
        assertEquals("Locomotion", shelf("locomotion")["title"].asString())
        assertTrue(stride in shelf("locomotion").clipSlugs(), "the newest stands first on its shelf")
        assertTrue(swing in shelf("combat").clipSlugs())

        //  Ein Regal ganz: dieselbe Wand, nur diese Art.
        val whole = wall("kind=locomotion&size=50")
        assertTrue(stride in whole.clipSlugs())
        assertTrue(swing !in whole.clipSlugs())
    }

    /** Die Seiten dazu: Regale im HTML, ein ganzes Regal mit seinem Namen im Reiter. */
    @Test
    fun `the pages show shelves and name an opened one`() {
        val word = motionWord()
        val maker = login("pager" + unique())
        upload(maker, "Paged One", word, "wave")
        upload(maker, "Paged Two", word, "wave")

        val home = mvc.get("/").andExpect { status { isOk() } }.andReturn().response.contentAsString
        assertTrue(home.contains("class=\"shelf\""), "the home page stands there as shelves")
        assertTrue(home.contains("Gestures and emotes"))
        assertTrue(home.contains("Paged One") && home.contains("Paged Two"), "each clip is its own card")

        val opened = mvc.get("/?kind=gestures").andExpect { status { isOk() } }.andReturn().response.contentAsString
        assertTrue(opened.contains("<title>Gestures and emotes"), "the tab names the shelf")
        assertTrue(opened.contains("Paged One") && opened.contains("Paged Two"))
        assertTrue(!opened.contains("class=\"shelf\""))

        //  Ein Link auf einen Stapel aus dem einen Tag, an dem es sie gab:
        //  er zeigt sein Regal.
        val old = mvc.get("/?kind=gestures&motion=" + MotionKinds.keyOf(word)).andExpect { status { isOk() } }
            .andReturn().response.contentAsString
        assertTrue(old.contains("<title>Gestures and emotes"))
    }

    // ── Die Regeln selbst ───────────────────────────────────────────────

    @Test
    fun `the kind comes from the first tag that names one`() {
        assertEquals("gestures", MotionKinds.kindOf(listOf("thumbs-up", "yes", "gesture", "emote", "in-place")))
        assertEquals("gestures", MotionKinds.kindOf(listOf("celebrate", "fist-pump")))
        //  `reaction` heisst im Vokabular `hit-reaction` - hier nicht.
        assertEquals("gestures", MotionKinds.kindOf(listOf("disbelief", "reaction", "gesture")))
        assertEquals("combat", MotionKinds.kindOf(listOf("hit-reaction")))
        assertEquals("locomotion", MotionKinds.kindOf(listOf("walk-cycle")))
        assertEquals("locomotion", MotionKinds.kindOf(listOf("running", "loop")))
        assertEquals("idle", MotionKinds.kindOf(listOf("idle", "look", "loop")))
        assertEquals("other", MotionKinds.kindOf(listOf("head-shake")))
        assertEquals("other", MotionKinds.kindOf(emptyList()))
    }

    /** Das Bewegungswort entscheidet nur noch, in welches Regal ein Clip ohne Artwort kommt. */
    @Test
    fun `the motion is the first tag that is neither a kind nor a form`() {
        assertEquals("stop", MotionKinds.motionTag(listOf("stop", "gesture")))
        assertEquals("stop", MotionKinds.motionTag(listOf("gesture", "emote", "stop")))
        assertEquals("walk", MotionKinds.motionTag(listOf("loop", "in-place", "walk")))
        assertNull(MotionKinds.motionTag(listOf("gesture", "loop", "in-place")))
        assertNull(MotionKinds.motionTag(emptyList()))

        assertEquals(MotionKinds.keyOf("cheer"), MotionKinds.keyOf("celebrate"), "one word in the vocabulary")
        assertEquals(MotionKinds.keyOf("wave"), MotionKinds.keyOf("waving"), "one stem")
    }

    /** Waechst das Vokabular, soll das neue Wort nicht still im Regal "More" landen. */
    @Test
    fun `every word of the tag vocabulary has a shelf or is a form`() {
        val forms = setOf("loop", "in-place", "root-motion")
        val homeless = TagVocabulary.canonical.filter { it !in forms && MotionKinds.kindOf(listOf(it)) == MotionKinds.OTHER }
        assertEquals(emptyList(), homeless)
    }
}
