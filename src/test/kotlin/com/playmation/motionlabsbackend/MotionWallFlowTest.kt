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
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * Die gefaltete Wand: dieselbe Bewegung in mehreren Fassungen ist EINE Karte,
 * die Startseite ordnet nach Art - und wer nicht danach fragt (die Workbench),
 * bekommt die Wand, wie sie war.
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
     * teilen EINE Datenbank, und ein `wave` faltete sich mit den Clips der
     * anderen. Mit `x` am Ende, damit [com.playmation.motionlabsbackend.catalog.TagText.key]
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

    private fun hint(tags: String) =
        mvc.get("/api/v1/catalog/motion?tags=$tags").andExpect { status { isOk() } }.body()

    /** Der Stapel mit diesem Schluessel auf einer Seite der Wand, oder null. */
    private fun JsonNode.stack(key: String): JsonNode? =
        this["items"].firstOrNull { it["kind"].asString() == "motion" && it["motion"]["key"].asString() == key }
            ?.get("motion")

    private fun JsonNode.clipSlugs(): List<String> =
        this["items"].filter { it["kind"].asString() == "clip" }.map { it["clip"]["slug"].asString() }

    // ── Tests ───────────────────────────────────────────────────────────

    /**
     * Der Fall, fuer den es die gefaltete Wand gibt: zwei Leute teilen dieselbe
     * Bewegung, und auf der Wand steht EINE Karte - aufgeschlagen liegen beide
     * nebeneinander.
     */
    @Test
    fun `the same motion from two people is one stack, and opening it shows both`() {
        val word = motionWord()
        val key = MotionKinds.keyOf(word)
        val first = login("fencer" + unique())
        val second = login("duelist" + unique())

        val one = upload(first, "Lunge, Short", word, "gesture")
        val two = upload(second, "Lunge, Long", word, "gesture")
        val other = upload(first, "Something Else", "solo" + unique() + "x", "gesture")

        val page = wall("fold=motion&size=50")
        val stack = assertNotNull(page.stack(key), "the two lunges fold into one stack")
        assertEquals(2, stack["clips"].asInt())
        assertEquals(2, stack["creators"].asInt())
        assertEquals("gestures", stack["kind"].asString())
        assertEquals(MotionKinds.label(word), stack["title"].asString())
        assertTrue(stack["cover"]["slug"].asString() in listOf(one, two))

        val singles = page.clipSlugs()
        assertTrue(other in singles, "a motion with one version is a plain clip card")
        assertTrue(one !in singles && two !in singles, "the stacked versions do not stand beside their stack")

        //  Aufgeschlagen: die Fassungen einzeln, und nur sie.
        val opened = wall("kind=gestures&motion=$key")
        assertEquals(2, opened["total"].asInt())
        assertEquals(setOf(one, two), opened.clipSlugs().toSet())
        assertTrue(opened["items"].all { it["kind"].asString() == "clip" })

        //  Wer sucht, findet Clips einzeln - `fold` gilt daneben nicht.
        val searched = wall("tag=$word&fold=motion")
        assertEquals(setOf(one, two), searched.clipSlugs().toSet())
        assertNull(searched.stack(key))
    }

    /**
     * Die Workbench liest `/api/v1/catalog` ohne `fold` und kennt nur `clip`
     * und `pack`. Ein Stapel darin waere fuer sie ein Platz ohne Inhalt.
     */
    @Test
    fun `without asking for it the wall has no stacks`() {
        val word = motionWord()
        val maker = login("plain" + unique())
        val one = upload(maker, "Plain One", word, "gesture")
        val two = upload(maker, "Plain Two", word, "gesture")

        val page = wall("size=50")
        assertTrue(page["items"].all { it["kind"].asString() in setOf("clip", "pack") })
        assertTrue(page["items"].none { it.has("motion") && !it["motion"].isNull })
        assertTrue(page.clipSlugs().containsAll(listOf(one, two)), "both stand there one by one, as before")
    }

    /**
     * Ein Pack bleibt eine Karte, und seine Clips zaehlen als Fassungen mit -
     * aber einen Stapel gibt es erst, wenn eine Fassung frei liegt. Sonst
     * zeigte er dieselben Clips wie der Pack daneben.
     */
    @Test
    fun `clips in a pack count as versions, but a stack needs one that lies free`() {
        val word = motionWord()
        val key = MotionKinds.keyOf(word)
        val maker = login("packer" + unique())

        val a = upload(maker, "Packed A", word, "gesture")
        val b = upload(maker, "Packed B", word, "gesture")
        val packSlug = createPack(maker, "Lunge Pack " + unique(), listOf(a, b))

        val before = wall("fold=motion&size=50")
        assertNull(before.stack(key), "nothing lies free - the pack card is all there is")
        assertTrue(before["items"].any { it["kind"].asString() == "pack" && it["pack"]["slug"].asString() == packSlug })
        assertTrue(a !in before.clipSlugs() && b !in before.clipSlugs())
        assertEquals(2, hint("$word,gesture")["clips"].asInt(), "they are versions all the same")

        val free = upload(maker, "Free C", word, "gesture")
        val after = wall("fold=motion&size=50")
        val stack = assertNotNull(after.stack(key))
        assertEquals(3, stack["clips"].asInt())
        assertEquals(free, stack["cover"]["slug"].asString(), "the cover is a version that lies free")
        assertEquals(setOf(a, b, free), wall("motion=$key").clipSlugs().toSet())
    }

    /** Die Startseite: ein Regal je Art, in fester Reihenfolge, und nur die, in denen etwas liegt. */
    @Test
    fun `the home shelves sort the wall by kind of motion`() {
        val word = motionWord()
        val maker = login("shelver" + unique())
        val stride = upload(maker, "Odd Stride", word, "walk")
        val swing = upload(maker, "Odd Swing", "swing" + unique() + "x", "sword")

        val shelves = mvc.get("/api/v1/catalog/shelves").andExpect { status { isOk() } }.body()["shelves"]
        val ids = shelves.map { it["kind"].asString() }
        assertEquals(MotionKinds.all.map { it.id }.filter { it in ids }, ids, "in the order of the kinds")
        assertTrue(shelves.all { it["items"].size() > 0 && it["total"].asInt() >= it["items"].size() })

        fun shelf(kind: String) = shelves.first { it["kind"].asString() == kind }
        assertEquals("Locomotion", shelf("locomotion")["title"].asString())
        assertTrue(stride in shelf("locomotion").clipSlugs(), "the newest stands first on its shelf")
        assertTrue(swing in shelf("combat").clipSlugs())

        //  Ein Regal ganz: dieselbe gefaltete Wand, nur diese Art.
        val whole = wall("kind=locomotion&size=50")
        assertTrue(stride in whole.clipSlugs())
        assertTrue(swing !in whole.clipSlugs())
    }

    /** Was das Schlagwortfeld beim Teilen zeigt: wohin der Clip kaeme. */
    @Test
    fun `the tag field learns which stack a clip would join`() {
        val word = motionWord()
        val key = MotionKinds.keyOf(word)
        val maker = login("asker" + unique())

        val fresh = hint("$word,gesture")
        assertEquals(0, fresh["clips"].asInt(), "nothing there yet - it would start a stack")
        assertEquals(key, fresh["key"].asString())
        assertEquals(word, fresh["tag"].asString())
        assertEquals("gestures", fresh["kind"].asString())

        upload(maker, "Asked One", word, "gesture")
        upload(maker, "Asked Two", "gesture", word)

        val joined = hint("gesture,$word")
        assertEquals(2, joined["clips"].asInt(), "`gesture` names a kind, not the motion - the next tag does")
        assertEquals(word, joined["tag"].asString())
        assertEquals("Gestures and emotes", joined["kindTitle"].asString())

        //  Wer keine Art nennt, schliesst sich dem Stapel an, den es gibt.
        val bare = hint(word)
        assertEquals("gestures", bare["kind"].asString())
        assertEquals(2, bare["clips"].asInt())

        val none = hint("gesture,loop")
        assertTrue(none.path("key").let { it.isNull || it.isMissingNode }, "no tag names a motion")
        assertEquals("gestures", none["kind"].asString())
    }

    /** Die Seiten dazu: Regale im HTML, und ein aufgeschlagener Stapel traegt seinen Namen. */
    @Test
    fun `the pages show shelves and name an opened stack`() {
        val word = motionWord()
        val key = MotionKinds.keyOf(word)
        val maker = login("pager" + unique())
        upload(maker, "Paged One", word, "wave")
        upload(maker, "Paged Two", word, "wave")

        val home = mvc.get("/").andExpect { status { isOk() } }.andReturn().response.contentAsString
        assertTrue(home.contains("class=\"shelf\""), "the home page stands there as shelves")
        assertTrue(home.contains("Gestures and emotes"))
        assertTrue(home.contains("kind=gestures&amp;motion=$key") || home.contains("kind=gestures&motion=$key"),
            "the stack links to its versions")

        val opened = mvc.get("/?kind=gestures&motion=$key").andExpect { status { isOk() } }
            .andReturn().response.contentAsString
        assertTrue(opened.contains(MotionKinds.label(word) + " animations"))
        assertTrue(opened.contains("data-kind=\"Gestures and emotes\""))
        assertTrue(opened.contains("Paged One") && opened.contains("Paged Two"))
        assertTrue(!opened.contains("class=\"shelf\""))

        //  Ein ganzes Regal: seine Wand, und sein Name im Reiter.
        val shelf = mvc.get("/?kind=gestures").andExpect { status { isOk() } }.andReturn().response.contentAsString
        assertTrue(shelf.contains("<title>Gestures and emotes"), "the tab names the shelf")
        assertTrue(!shelf.contains("class=\"shelf\""))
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

    @Test
    fun `the motion is the first tag that is neither a kind nor a form`() {
        assertEquals("stop", MotionKinds.motionTag(listOf("stop", "gesture")))
        assertEquals("stop", MotionKinds.motionTag(listOf("gesture", "emote", "stop")))
        assertEquals("walk", MotionKinds.motionTag(listOf("loop", "in-place", "walk")))
        assertNull(MotionKinds.motionTag(listOf("gesture", "loop", "in-place")))
        assertNull(MotionKinds.motionTag(emptyList()))

        assertEquals(MotionKinds.keyOf("cheer"), MotionKinds.keyOf("celebrate"), "one word in the vocabulary")
        assertEquals(MotionKinds.keyOf("wave"), MotionKinds.keyOf("waving"), "one stem")
        assertEquals("Come Here", MotionKinds.label("come-here"))
    }

    /** Waechst das Vokabular, soll das neue Wort nicht still im Regal "More" landen. */
    @Test
    fun `every word of the tag vocabulary has a shelf or is a form`() {
        val forms = setOf("loop", "in-place", "root-motion")
        val homeless = TagVocabulary.canonical.filter { it !in forms && MotionKinds.kindOf(listOf(it)) == MotionKinds.OTHER }
        assertEquals(emptyList(), homeless)
    }
}
