package com.playmation.motionlabsbackend.web

import com.playmation.motionlabsbackend.auth.SignInProviders
import com.playmation.motionlabsbackend.catalog.Declaration
import com.playmation.motionlabsbackend.common.ApiError
import com.playmation.motionlabsbackend.common.ApiErrorResponse
import com.playmation.motionlabsbackend.common.PortalException
import com.playmation.motionlabsbackend.config.PortalProperties
import com.playmation.motionlabsbackend.format.AwclipSchema
import com.playmation.motionlabsbackend.messages.MessagePerson
import com.playmation.motionlabsbackend.messages.MessageService
import com.playmation.motionlabsbackend.system.SystemSettingsService
import jakarta.servlet.http.HttpServletRequest
import org.slf4j.LoggerFactory
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.http.converter.HttpMessageNotReadableException
import org.springframework.web.HttpRequestMethodNotSupportedException
import org.springframework.web.bind.MissingServletRequestParameterException
import org.springframework.web.bind.annotation.ExceptionHandler
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RestController
import org.springframework.web.bind.annotation.RestControllerAdvice
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException
import org.springframework.web.multipart.MaxUploadSizeExceededException
import org.springframework.web.multipart.support.MissingServletRequestPartException
import org.springframework.security.core.context.SecurityContextHolder
import org.springframework.web.servlet.ModelAndView
import org.springframework.web.servlet.resource.NoResourceFoundException

/**
 * Was die Workbench beim Start und vor jedem Upload wissen muss - erreichbar
 * auch bei abgeschalteter Community (Kill Switch).
 */
@RestController
@RequestMapping("/api/v1")
class StatusController(
    private val settings: SystemSettingsService,
    private val portal: PortalProperties,
    private val build: BuildStamp,
    private val providers: SignInProviders,
    private val messages: MessageService,
) {

    data class LicenseInfo(val id: String, val name: String, val summary: String, val url: String)

    data class StatusResponse(
        val communityEnabled: Boolean,
        val uploadsEnabled: Boolean,
        /** Ob die Figuren-Seite ueberhaupt angeboten wird - siehe SystemSettingsService. */
        val charactersEnabled: Boolean,
        /**
         * Ob das Teilen aus einer Datei im Browser an ist (`upload.html`) -
         * fuer die Seite und die Admin-Schalter. Die Workbench braucht es
         * nicht: sie importiert einen solchen Clip ohnehin.
         */
        val webUploadEnabled: Boolean,
        val formatVersion: Int,
        val declarationText: String,
        val declarationVersion: Int,
        val licenses: List<LicenseInfo>,
        /**
         * Ob Discord angeboten wird. Steht noch hier, weil es in `/api/v1/status`
         * steht und damit Schnittstelle ist; die Liste darunter sagt mehr.
         */
        val discordSignIn: Boolean,
        /** Die angebotenen Anmeldungen, etwa `["discord", "github"]` - siehe [SignInProviders]. */
        val signInProviders: List<String>,
        val devLogin: Boolean,
        /** Welcher Stand antwortet hier - siehe [BuildStamp]. */
        val build: BuildInfo,
        /**
         * Ob der Upload die T-Pose der Quellfigur mitschicken soll (Feld
         * `restPose`, siehe [com.playmation.motionlabsbackend.format.RestPose]).
         * Ohne diese Zusage schickt die Workbench sie nicht - so konnte sie das
         * Feld schon mitbringen, bevor ein Server es annahm.
         */
        val restPoseWanted: Boolean,
        /**
         * Ob es das Discord-Schaufenster gibt - nur dann bietet die Workbench
         * beim Teilen das Haekchen an (Feld `announce`, siehe
         * [com.playmation.motionlabsbackend.showcase.ShowcaseService]).
         */
        val discordShowcase: Boolean,
        /**
         * Ob es das Forum fuer Clip-Wuensche gibt - nur dann bietet die leere
         * Suche der Workbench "Ask for it on Discord" an (Schema 24, siehe
         * [com.playmation.motionlabsbackend.requests.ClipRequestService]).
         */
        val clipRequests: Boolean,
        /**
         * Ob dieser Server Direktnachrichten kann (Schema 23, `messages/`).
         * Die Workbench zeigt ihr Postfach nur dann - so kann sie es schon
         * mitbringen, bevor der Server ausgerollt ist, ohne ins Leere zu fragen.
         */
        val directMessages: Boolean,
        /**
         * Wer hinter "Support" oben im Postfach steht (MessageService.support),
         * oder null - dann gibt es den Eintrag nicht. Steht hier, damit der
         * Eintrag auch ohne bestehendes Gespraech erscheint.
         */
        val support: MessagePerson?,
        /**
         * Ob es `GET /api/v1/me/suggestions` gibt ("People you may know",
         * profile/SuggestionService.kt). Ohne die Zusage fragt die Workbench nicht.
         */
        val suggestions: Boolean,
    )

    data class BuildInfo(val number: String, val commit: String, val time: String)

    @GetMapping("/status")
    fun status() = StatusResponse(
        settings.communityEnabled(), settings.uploadsEnabled(), settings.charactersEnabled(),
        settings.webUploadEnabled(),
        AwclipSchema.FORMAT_VERSION,
        Declaration.TEXT, Declaration.VERSION, licenses(),
        discordSignIn = providers.isEnabled("discord"),
        signInProviders = providers.enabled.map { it.id },
        devLogin = portal.devLogin,
        build = BuildInfo(build.number, build.commit, build.time),
        restPoseWanted = true,
        discordShowcase = portal.showcase.discordWebhookUrl.isNotBlank() && settings.uploadsEnabled(),
        clipRequests = portal.requests.discordWebhookUrl.isNotBlank(),
        directMessages = true,
        support = messages.support(),
        suggestions = true,
    )

    /**
     * Zwei Möglichkeiten, nicht fünf Lizenzen: teilen oder nicht. Wer eine
     * Animation lädt, will sie benutzen und ändern dürfen, ohne Buch darüber
     * zu führen, wem er sie verdankt - dafür CC0. Privat heißt: nur man
     * selbst (seit Schema 10; vorher jeder mit dem Link).
     */
    @GetMapping("/licenses")
    fun licenses() = listOf(
        LicenseInfo(
            AwclipSchema.LICENSE_PUBLIC, "CC0",
            "Public. Anyone may use and change it, also commercially, without having to credit you.",
            "https://creativecommons.org/publicdomain/zero/1.0/",
        ),
        LicenseInfo(
            AwclipSchema.LICENSE_PRIVATE, "Private",
            "Only you can see it - not listed, not searchable, and its link opens it for nobody else.",
            "",
        ),
    ).also { list -> check(list.map { it.id } == AwclipSchema.LICENSES) }
}

@RestControllerAdvice
class ApiExceptionHandler(private val shell: ShellModel) {
    private val log = LoggerFactory.getLogger(javaClass)

    private fun error(status: HttpStatus, code: String, message: String, slug: String? = null) =
        ResponseEntity.status(status).body(ApiErrorResponse(ApiError(code, message, slug)))

    @ExceptionHandler(PortalException::class)
    fun portal(ex: PortalException) = error(ex.status, ex.code, ex.message ?: ex.code, ex.slug)

    @ExceptionHandler(MaxUploadSizeExceededException::class)
    fun tooLarge(ex: MaxUploadSizeExceededException) = error(HttpStatus.PAYLOAD_TOO_LARGE, "too-large", "The file is too large.")

    @ExceptionHandler(
        HttpMessageNotReadableException::class,
        MissingServletRequestParameterException::class,
        MissingServletRequestPartException::class,
        MethodArgumentTypeMismatchException::class,
    )
    fun badRequest(ex: Exception) = error(HttpStatus.BAD_REQUEST, "invalid-request", "The request is malformed.")

    @ExceptionHandler(HttpRequestMethodNotSupportedException::class)
    fun method(ex: HttpRequestMethodNotSupportedException) = error(HttpStatus.METHOD_NOT_ALLOWED, "method-not-allowed", "Method not allowed.")

    /**
     * Eine Adresse, die es nicht gibt.
     *
     * Bis hierher bekam JEDER dafuer rohes JSON zu sehen - auch jemand, der in
     * Discord einem alten Link folgt und einen Browser vor sich hat.
     * `{"error":{"code":"not-found"}}` ist fuer einen Menschen keine Auskunft,
     * sondern der Eindruck, hier sei etwas kaputt.
     *
     * Die Unterscheidung laeuft ueber den Pfad, nicht ueber den Accept-Kopf:
     * unter `/api/` liegt die Schnittstelle, alles andere ist eine Seite. Das
     * ist auch dann richtig, wenn ein Werkzeug ohne Accept-Kopf anfragt.
     */
    @ExceptionHandler(NoResourceFoundException::class)
    fun notFound(ex: NoResourceFoundException, request: HttpServletRequest): Any {
        if (request.requestURI.startsWith("/api/"))
            return error(HttpStatus.NOT_FOUND, "not-found", "Not found.")

        return ModelAndView("notfound").apply {
            status = HttpStatus.NOT_FOUND
            shell.fill(model, SecurityContextHolder.getContext().authentication)
        }
    }

    @ExceptionHandler(Exception::class)
    fun unexpected(ex: Exception): ResponseEntity<ApiErrorResponse> {
        log.error("Unexpected error", ex)
        return error(HttpStatus.INTERNAL_SERVER_ERROR, "internal", "Something went wrong on our side.")
    }
}
