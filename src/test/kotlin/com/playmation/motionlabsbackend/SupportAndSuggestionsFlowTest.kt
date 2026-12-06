package com.playmation.motionlabsbackend

import com.playmation.motionlabsbackend.account.AccountRepository
import com.playmation.motionlabsbackend.account.AccountStatus
import com.playmation.motionlabsbackend.account.Role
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
import org.springframework.test.web.servlet.post
import tools.jackson.databind.JsonNode
import tools.jackson.databind.json.JsonMapper
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * "Support" oben im Postfach und "People you may know".
 *
 * Support (Testprofil: `portal.messages.support-handle = helpdesk`): nie eine
 * Anfrage, auch fuer eingeschraenkte Konten erreichbar, Blockieren wirkt
 * weiter. Vorschlaege: nur aus Sichtbarem, nie wem man schon folgt, nie wer
 * auf Sperre steht.
 */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
class SupportAndSuggestionsFlowTest {

    @Autowired lateinit var mvc: MockMvc
    @Autowired lateinit var accounts: AccountRepository

    private val json = JsonMapper.builder().build()

    // ── Hilfen ──────────────────────────────────────────────────────────

    private fun ResultActionsDsl.body(): JsonNode = json.readTree(andReturn().response.contentAsString)

    private fun unique() = UUID.randomUUID().toString().replace("-", "").take(8)

    private fun login(name: String): String =
        mvc.post("/api/v1/dev/login") {
            contentType = MediaType.APPLICATION_JSON
            content = """{"name":"$name"}"""
            with(csrf())
        }.andExpect { status { isOk() } }.body()["token"].asString()

    private fun support(): String = login(SUPPORT)

    private fun sendTo(token: String, handle: String, text: String) =
        mvc.post("/api/v1/users/$handle/messages") {
            contentType = MediaType.APPLICATION_JSON
            content = json.writeValueAsString(mapOf("body" to text))
            header("Authorization", "Bearer $token")
        }

    private fun list(token: String): List<JsonNode> =
        mvc.get("/api/v1/me/conversations") { header("Authorization", "Bearer $token") }
            .andExpect { status { isOk() } }.body().toList()

    private fun with(token: String, handle: String): JsonNode =
        mvc.get("/api/v1/users/$handle/conversation") { header("Authorization", "Bearer $token") }
            .andExpect { status { isOk() } }.body()

    private fun follow(token: String, handle: String) =
        mvc.post("/api/v1/users/$handle/follow") {
            contentType = MediaType.APPLICATION_JSON
            content = """{"following":true}"""
            header("Authorization", "Bearer $token")
        }.andExpect { status { isOk() } }

    private fun block(token: String, handle: String) =
        mvc.post("/api/v1/users/$handle/block") {
            contentType = MediaType.APPLICATION_JSON
            content = """{"blocked":true}"""
            header("Authorization", "Bearer $token")
        }.andExpect { status { isOk() } }

    private fun suggestions(token: String): List<JsonNode> =
        mvc.get("/api/v1/me/suggestions?limit=30") { header("Authorization", "Bearer $token") }
            .andExpect { status { isOk() } }.body().toList()

    private fun restrict(handle: String) {
        val account = accounts.findByHandle(handle)!!
        account.status = AccountStatus.RESTRICTED
        accounts.save(account)
    }

    // ── Support ─────────────────────────────────────────────────────────

    @Test
    fun `the status names the support account and offers suggestions`() {
        support()
        val status = mvc.get("/api/v1/status").andExpect { status { isOk() } }.body()
        assertEquals(SUPPORT, status["support"]["handle"].asString())
        assertTrue(status["suggestions"].asBoolean())
    }

    @Test
    fun `writing to support is never a request and has no request limit`() {
        val supportToken = support()
        val alice = "alice" + unique()
        val aliceToken = login(alice)

        //  Vorher: das leere Gespraech sagt, dass keine Anfrage noetig ist.
        val fresh = with(aliceToken, SUPPORT)
        assertTrue(fresh["support"].asBoolean())
        assertFalse(fresh["requestNeeded"].asBoolean())
        assertTrue(fresh["cannotSend"].isNull)

        val first = sendTo(aliceToken, SUPPORT, "The import button does nothing.")
            .andExpect { status { isCreated() } }.body()
        assertEquals("accepted", first["state"].asString())

        //  Mehr als die drei Nachrichten einer Anfrage gehen durch.
        repeat(4) { sendTo(aliceToken, SUPPORT, "More detail $it").andExpect { status { isCreated() } } }

        val alicesRow = list(aliceToken).single()
        assertTrue(alicesRow["support"].asBoolean())
        assertEquals("accepted", alicesRow["state"].asString())

        //  Beim Support steht es unter Chats, nicht unter Anfragen.
        val supportRow = list(supportToken).single { it["with"]["handle"].asString() == alice }
        assertEquals("accepted", supportRow["state"].asString())
        assertFalse(supportRow["support"].asBoolean())
        assertTrue(supportRow["unread"].asBoolean())
    }

    @Test
    fun `a restricted account still reaches support but no one else`() {
        support()
        val bob = "bob" + unique()
        val carol = "carol" + unique()
        val bobToken = login(bob)
        login(carol)
        restrict(bob)

        sendTo(bobToken, carol, "Hi").andExpect {
            status { isForbidden() }
            jsonPath("$.error.code") { value("restricted") }
        }
        assertTrue(with(bobToken, SUPPORT)["cannotSend"].isNull)
        sendTo(bobToken, SUPPORT, "Why was my clip removed?").andExpect { status { isCreated() } }
    }

    @Test
    fun `an answer from support arrives as a chat, not as a request`() {
        val supportToken = support()
        val dave = "dave" + unique()
        val daveToken = login(dave)

        val sent = sendTo(supportToken, dave, "Thanks for the bug report!")
            .andExpect { status { isCreated() } }.body()
        assertEquals("accepted", sent["state"].asString())

        val row = list(daveToken).single()
        assertEquals("accepted", row["state"].asString())
        assertTrue(row["support"].asBoolean())
    }

    /**
     * Handles sind frei waehlbar. Wer das Support-Handle traegt, ohne
     * Moderator zu sein, ist nicht der Support - sonst koennte sich jeder,
     * der ein freigewordenes Handle bekommt, als "Support" ausgeben.
     */
    @Test
    fun `the support handle alone does not make support`() {
        support()
        val account = accounts.findByHandle(SUPPORT)!!
        account.role = Role.USER
        accounts.save(account)
        try {
            val status = mvc.get("/api/v1/status").andExpect { status { isOk() } }.body()
            assertTrue(status["support"].isNull)

            val frank = "frank" + unique()
            val sent = sendTo(login(frank), SUPPORT, "Hi").andExpect { status { isCreated() } }.body()
            assertEquals("request-out", sent["state"].asString())
        } finally {
            //  Anmelden setzt die Rolle neu aus admin-discord-ids.
            support()
        }
        assertEquals(Role.ADMIN, accounts.findByHandle(SUPPORT)!!.role)
    }

    @Test
    fun `blocking support still blocks`() {
        support()
        val erin = "erin" + unique()
        val erinToken = login(erin)
        block(erinToken, SUPPORT)

        assertEquals("blocked-by-you", with(erinToken, SUPPORT)["cannotSend"].asString())
        sendTo(erinToken, SUPPORT, "Hello?").andExpect { status { isForbidden() } }
    }

    // ── Vorschlaege ─────────────────────────────────────────────────────

    @Test
    fun `suggestions come from follows and leave out who is followed or blocked`() {
        val me = "me" + unique()
        val friend = "friend" + unique()
        val friendOfFriend = "fof" + unique()
        val fan = "fan" + unique()
        val troll = "troll" + unique()

        val meToken = login(me)
        val friendToken = login(friend)
        login(friendOfFriend)
        val fanToken = login(fan)
        val trollToken = login(troll)

        follow(meToken, friend)
        follow(friendToken, friendOfFriend)
        follow(fanToken, me)
        follow(trollToken, me)
        block(meToken, troll)

        val shown = suggestions(meToken).associateBy { it["handle"].asString() }

        //  Wem man schon folgt, und man selbst: nie.
        assertFalse(friend in shown)
        assertFalse(me in shown)
        //  Wer auf Sperre steht: nie, auch wenn er einem folgt.
        assertFalse(troll in shown)

        val fof = shown.getValue(friendOfFriend)
        assertEquals("followed-by", fof["reason"].asString())
        assertEquals(friend, fof["via"].asString())
        assertEquals(1, fof["mutuals"].asInt())

        assertEquals("follows-you", shown.getValue(fan)["reason"].asString())

        //  Folgt mir zieht staerker als ein gemeinsamer Bekannter.
        val order = suggestions(meToken).map { it["handle"].asString() }
        assertTrue(order.indexOf(fan) < order.indexOf(friendOfFriend))
    }

    @Test
    fun `suggestions need a sign-in`() {
        mvc.get("/api/v1/me/suggestions").andExpect { status { isUnauthorized() } }
    }

    @Test
    fun `a suggestion without a follow trail names no one`() {
        val me = "me" + unique()
        val fan = "fan" + unique()
        val meToken = login(me)
        follow(login(fan), me)

        val row = suggestions(meToken).single { it["handle"].asString() == fan }
        assertNull(row["via"]?.takeUnless { it.isNull })
    }

    companion object {
        const val SUPPORT = "helpdesk"
    }
}
