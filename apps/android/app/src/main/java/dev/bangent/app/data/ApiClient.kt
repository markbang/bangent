package dev.bangent.app.data

import dev.bangent.app.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.io.InterruptedIOException
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import javax.net.ssl.SSLException
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * The bangent HTTP and SSE API. One instance per server origin; it keeps the cookie and CSRF state the server issues and
 * speaks the same protocol as the web client (self-hosted apps/the web).
 */
class ApiClient(
    val baseUrl: HttpUrl,
    private val client: OkHttpClient,
    private val streamClient: OkHttpClient,
    private val cookieJar: PersistentCookieJar,
    private val onUnauthorized: () -> Unit,
) {
    private val json = AppPreferences.json
    private val origin = originOf(baseUrl)

    private fun url(path: String): HttpUrl =
        baseUrl.resolve(path) ?: throw AppFailure.InvalidUrl(UrlProblem.HOST)

    private fun builder(path: String): Request.Builder = builder(url(path))

    private fun builder(target: HttpUrl): Request.Builder = Request.Builder()
        .url(target)
        .header("origin", origin)
        .header("referer", "$origin/")
        .header("user-agent", "Bangent-Android/${BuildConfig.VERSION_NAME}")

    private suspend fun execute(request: Request, authenticated: Boolean): String {
        val response = awaitCall(client.newCall(request))
        response.use {
            val text = it.body?.string().orEmpty()
            if (!it.isSuccessful) {
                val failure = failureFrom(it.code, text)
                if (it.code == 401 && authenticated) onUnauthorized()
                throw failure
            }
            return text
        }
    }

    private suspend fun awaitCall(call: Call): Response = suspendCancellableCoroutine { cont ->
        cont.invokeOnCancellation { call.cancel() }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (cont.isCancelled) return
                cont.resumeWithException(ioFailure(e))
            }

            override fun onResponse(call: Call, response: Response) {
                if (cont.isCancelled) {
                    response.close()
                    return
                }
                cont.resume(response)
            }
        })
    }

    private fun failureFrom(status: Int, text: String): AppFailure {
        val body = runCatching { json.parseToJsonElement(text).jsonObject }.getOrNull()
        val error = body?.get("error")
        val nested = error as? JsonObject
        val code = nested?.get("code")?.jsonPrimitive?.contentOrNull
            ?: (error?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotEmpty() } ?: "http-$status")
        val message = nested?.get("message")?.jsonPrimitive?.contentOrNull
            ?: (error?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotEmpty() } ?: text.take(500))
        return AppFailure.Http(status, code, message)
    }

    private fun ioFailure(e: IOException): AppFailure = when (e) {
        is UnknownHostException, is ConnectException, is SocketTimeoutException, is InterruptedIOException -> AppFailure.Unreachable
        is SSLException -> AppFailure.Network(e.message ?: "TLS handshake failed.")
        else -> AppFailure.Network(e.message ?: "The connection failed.")
    }

    private inline fun <reified T> decode(text: String): T = try {
        json.decodeFromString<T>(text)
    } catch (e: SerializationException) {
        throw AppFailure.Network("The server sent an unexpected response.")
    } catch (e: IllegalArgumentException) {
        throw AppFailure.Network("The server sent an unexpected response.")
    }

    private fun <T> decode(text: String, deserializer: DeserializationStrategy<T>): T = try {
        json.decodeFromString(deserializer, text)
    } catch (e: SerializationException) {
        throw AppFailure.Network("The server sent an unexpected response.")
    }

    private suspend inline fun <reified T> get(path: String, authenticated: Boolean = true): T =
        decode(execute(builder(path).get().build(), authenticated))

    private suspend inline fun <reified T> get(target: HttpUrl): T =
        decode(execute(builder(target).get().build(), true))

    private suspend inline fun <reified T> send(
        method: String,
        path: String,
        body: String = "",
        authenticated: Boolean = true,
    ): T {
        val csrf = cookieJar.value(CSRF_COOKIE)
        val builder = builder(path).header("accept", "application/json")
        if (method != "GET") {
            builder.header("content-type", "application/json")
            if (csrf != null) builder.header(CSRF_HEADER, csrf)
        }
        val request = builder.method(method, requestBody(method, body)).build()
        return decode(execute(request, authenticated))
    }

    private suspend fun sendEmpty(method: String, path: String, body: String = "") {
        val csrf = cookieJar.value(CSRF_COOKIE)
        val builder = builder(path).header("accept", "application/json")
        if (method != "GET") {
            builder.header("content-type", "application/json")
            if (csrf != null) builder.header(CSRF_HEADER, csrf)
        }
        val request = builder.method(method, requestBody(method, body)).build()
        execute(request, true)
    }

    private fun requestBody(method: String, body: String) = when {
        method == "GET" || method == "DELETE" -> null
        body.isEmpty() -> "{}".toRequestBody(JSON)
        else -> body.toRequestBody(JSON)
    }

    suspend fun health(): HealthDto = get("api/health", authenticated = false)

    suspend fun authState(): AuthStateDto = get("api/auth/state", authenticated = false)

    suspend fun me(): UserEnvelope = get("api/auth/me")

    suspend fun login(email: String, password: String): UserEnvelope = send(
        "POST",
        "api/auth/login",
        json.encodeToString(LoginBody.serializer(), LoginBody(email, password)),
        authenticated = false,
    )

    suspend fun setup(email: String, password: String): UserEnvelope = send(
        "POST",
        "api/auth/setup",
        json.encodeToString(LoginBody.serializer(), LoginBody(email, password)),
        authenticated = false,
    )

    suspend fun logout() = sendEmpty("POST", "api/auth/logout")

    suspend fun sessions(
        before: String? = null,
        archived: Boolean = false,
        query: String? = null,
        limit: Int = 100,
    ): SessionsDto = get(
        url("api/sessions").newBuilder().apply {
            if (before != null) addQueryParameter("before", before)
            if (archived) addQueryParameter("archived", "1")
            if (!query.isNullOrBlank()) addQueryParameter("q", query)
            addQueryParameter("limit", limit.toString())
        }.build(),
    )

    suspend fun history(sessionId: String, before: String?): HistoryDto = get(
        url("api/sessions/$sessionId/history").newBuilder().apply {
            if (before != null) addQueryParameter("before", before)
        }.build(),
    )

    fun sessionListEvents(): Flow<SseEvent> = events("api/sessions")

    suspend fun projects(): ProjectsDto = get("api/projects")

    suspend fun createProject(name: String): ProjectEnvelope = send(
        "POST",
        "api/projects",
        json.encodeToString(CreateProjectBody.serializer(), CreateProjectBody(name)),
    )

    suspend fun createSession(project: String?): SessionEnvelope = send(
        "POST",
        "api/sessions",
        json.encodeToString(CreateSessionBody.serializer(), CreateSessionBody(project)),
    )

    suspend fun snapshot(sessionId: String): SnapshotDto = get("api/sessions/$sessionId")

    suspend fun renameSession(sessionId: String, title: String): SessionEnvelope = send(
        "PATCH",
        "api/sessions/$sessionId",
        json.encodeToString(PatchSessionBody.serializer(), PatchSessionBody(title = title)),
    )

    suspend fun archiveSession(sessionId: String, archived: Boolean): SessionEnvelope = send(
        "PATCH",
        "api/sessions/$sessionId",
        json.encodeToString(PatchSessionBody.serializer(), PatchSessionBody(archived = archived)),
    )

    suspend fun deleteSession(sessionId: String) = sendEmpty("DELETE", "api/sessions/$sessionId")

    suspend fun prompt(sessionId: String, text: String, requestId: String): PromptAnswer = send(
        "POST",
        "api/sessions/$sessionId/prompt",
        json.encodeToString(PromptBody.serializer(), PromptBody(text = text, requestId = requestId)),
    )

    suspend fun abort(sessionId: String) = sendEmpty("POST", "api/sessions/$sessionId/abort")

    suspend fun compact(sessionId: String, instructions: String?) = sendEmpty(
        "POST",
        "api/sessions/$sessionId/compact",
        json.encodeToString(CompactBody.serializer(), CompactBody(instructions)),
    )

    suspend fun trust(sessionId: String, choice: String) = sendEmpty(
        "POST",
        "api/sessions/$sessionId/trust",
        json.encodeToString(TrustBody.serializer(), TrustBody(choice)),
    )

    suspend fun answerUi(sessionId: String, requestId: String, answer: JsonObject) = sendEmpty(
        "POST",
        "api/sessions/$sessionId/ui/$requestId",
        json.encodeToString(JsonObject.serializer(), answer),
    )

    suspend fun saveDraft(sessionId: String, draft: String) = sendEmpty(
        "PUT",
        "api/sessions/$sessionId/draft",
        json.encodeToString(DraftBody.serializer(), DraftBody(draft)),
    )

    suspend fun choices(sessionId: String): ChoicesDto = get("api/sessions/$sessionId/choices")

    suspend fun setModel(sessionId: String, provider: String, modelId: String, thinking: String?): ModelStateDto = send(
        "POST",
        "api/sessions/$sessionId/model",
        json.encodeToString(ModelBody.serializer(), ModelBody(provider, modelId, thinking)),
    )

    suspend fun setThinking(sessionId: String, level: String): ModelStateDto = send(
        "POST",
        "api/sessions/$sessionId/thinking",
        json.encodeToString(ThinkingBody.serializer(), ThinkingBody(level)),
    )

    suspend fun stats(sessionId: String): StatsDto = get("api/sessions/$sessionId/stats")

    suspend fun toolResult(sessionId: String, callId: String): ToolResultAnswer {
        val target = baseUrl.newBuilder()
            .addPathSegments("api/sessions/$sessionId/tool-result")
            .addQueryParameter("call", callId)
            .build()
        return decode(execute(builder(target).get().build(), true))
    }

    fun sessionEvents(sessionId: String, cursor: String?): Flow<SseEvent> = events("api/sessions/$sessionId/events", cursor)

    private fun events(path: String, cursor: String? = null): Flow<SseEvent> = flow {
        val requestBuilder = builder(path)
            .header("accept", "text/event-stream")
            .header("accept-encoding", "identity")
            .header("cache-control", "no-cache")
        if (cursor != null) requestBuilder.header("last-event-id", cursor)
        val call = streamClient.newCall(requestBuilder.get().build())
        val job = currentCoroutineContext()[Job]
        val handle = job?.invokeOnCompletion { call.cancel() }
        try {
            val response = call.execute()
            response.use {
                if (it.code == 401) {
                    onUnauthorized()
                    throw AppFailure.Unauthorized
                }
                if (!it.isSuccessful) {
                    throw failureFrom(it.code, it.body?.string().orEmpty())
                }
                val source = it.body?.source() ?: throw AppFailure.Network("The server sent an empty stream.")
                val parser = SseParser()
                while (true) {
                    val line = source.readUtf8Line() ?: break
                    val event = parser.feed(line) ?: continue
                    emit(event)
                }
            }
        } catch (e: IOException) {
            if (job?.isActive == false) throw kotlinx.coroutines.CancellationException()
            throw AppFailure.Unreachable
        } finally {
            handle?.dispose()
            call.cancel()
        }
    }.flowOn(Dispatchers.IO)

    companion object {
        private const val CSRF_COOKIE = "bangent_csrf"
        private const val CSRF_HEADER = "x-csrf-token"
        private val JSON = "application/json; charset=utf-8".toMediaType()
    }
}
