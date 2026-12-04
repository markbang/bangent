package dev.bangent.app.ui.files

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.viewModelScope
import dev.bangent.app.R
import dev.bangent.app.data.ApiClient
import dev.bangent.app.data.DirectoryEntryDto
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import okhttp3.Dispatcher
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.AbstractExecutorService
import java.util.concurrent.TimeUnit

@OptIn(ExperimentalCoroutinesApi::class)
class FilesViewModelTest {
    private val stores = mutableListOf<ViewModelStore>()
    private val viewModelJobs = mutableListOf<Job>()
    private val httpClients = mutableListOf<OkHttpClient>()

    @After
    fun tearDown() {
        stores.forEach { it.clear() }
        stores.clear()
        httpClients.forEach { it.dispatcher.cancelAll() }
        runBlocking {
            withTimeout(5_000) {
                viewModelJobs.forEach { it.cancelAndJoin() }
                viewModelJobs.clear()
            }
        }
        httpClients.forEach { client ->
            client.dispatcher.executorService.shutdown()
            client.connectionPool.evictAll()
        }
        httpClients.clear()
        Dispatchers.resetMain()
    }

    @Test
    fun `directory expand caches loaded entries, collapses without refetch, and retries after failure`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        Dispatchers.setMain(dispatcher)

        val requestedDirs = mutableListOf<String>()
        var failDocsOnce = true
        val api = fakeApi { request ->
            val dir = request.url.queryParameter("dir").orEmpty()
            requestedDirs += dir
            when (dir) {
                "" -> jsonResponse(
                    request,
                    """{"entries":[{"name":"src","kind":"folder"},{"name":"docs","kind":"folder"},{"name":"README.md","kind":"file"}]}""",
                )
                "src" -> jsonResponse(
                    request,
                    """{"entries":[{"name":"Main.kt","kind":"file"}]}""",
                )
                "docs" -> if (failDocsOnce) {
                    failDocsOnce = false
                    jsonResponse(request, """{"code":"internal","message":"boom"}""", code = 500)
                } else {
                    jsonResponse(request, """{"entries":[{"name":"DESIGN.md","kind":"file"}]}""")
                }
                else -> jsonResponse(request, """{"entries":[]}""")
            }
        }

        val vm = createViewModel(api, sessionId = "s1", initial = null)
        advanceUntilIdle()

        val root = vm.state.value.directories[""] as Listing.Loaded
        assertEquals(
            listOf(
                DirectoryEntryDto("src", "folder"),
                DirectoryEntryDto("docs", "folder"),
                DirectoryEntryDto("README.md", "file"),
            ),
            root.entries,
        )

        // Expanding "src" fetches once; collapsing and re-expanding uses the cached Listing.Loaded.
        vm.toggle("src")
        advanceUntilIdle()
        assertTrue("src" in vm.state.value.expanded)
        assertEquals(listOf(DirectoryEntryDto("Main.kt", "file")), (vm.state.value.directories["src"] as Listing.Loaded).entries)

        vm.toggle("src")
        assertFalse("src" in vm.state.value.expanded)

        vm.toggle("src")
        advanceUntilIdle()
        assertTrue("src" in vm.state.value.expanded)
        assertEquals(listOf("", "src"), requestedDirs)

        // Failed directory listing maps to Listing.Failed and retries on next expand.
        vm.toggle("docs")
        advanceUntilIdle()
        assertEquals(Listing.Failed, vm.state.value.directories["docs"])

        vm.toggle("docs") // collapse
        vm.toggle("docs") // re-expand triggers retry
        advanceUntilIdle()
        assertEquals(listOf(DirectoryEntryDto("DESIGN.md", "file")), (vm.state.value.directories["docs"] as Listing.Loaded).entries)
        assertEquals(listOf("", "src", "docs", "docs"), requestedDirs)
    }

    @Test
    fun `search debounces rapid queries, cancels stale requests, clears on blank, and handles failure`() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        Dispatchers.setMain(dispatcher)

        val searchQueries = mutableListOf<String>()
        val api = fakeApi { request ->
            val q = request.url.queryParameter("q")
            if (q != null) {
                searchQueries += q
                when (q) {
                    "fail" -> jsonResponse(request, """{"code":"internal","message":"search error"}""", code = 500)
                    else -> jsonResponse(request, """{"files":["apps/android/app/build.gradle.kts","DESIGN.md"]}""")
                }
            } else {
                jsonResponse(request, """{"entries":[]}""")
            }
        }

        val vm = createViewModel(api, sessionId = "s1", initial = null)
        advanceUntilIdle()

        // Typing quickly within the 150ms debounce window only dispatches the latest trimmed query.
        vm.setQuery("a")
        advanceTimeBy(100)
        runCurrent()
        assertTrue(searchQueries.isEmpty())

        vm.setQuery("  app ")
        advanceTimeBy(149)
        runCurrent()
        assertTrue(searchQueries.isEmpty())

        advanceTimeBy(1)
        runCurrent()
        assertEquals(listOf("app"), searchQueries)
        assertEquals(listOf("apps/android/app/build.gradle.kts", "DESIGN.md"), vm.state.value.results)
        assertFalse(vm.state.value.searchFailed)

        // Clearing query cancels any pending debounced search and resets results.
        vm.setQuery("pending")
        advanceTimeBy(80)
        runCurrent()
        vm.setQuery("   ")
        advanceTimeBy(200)
        runCurrent()
        assertEquals(listOf("app"), searchQueries)
        assertNull(vm.state.value.results)
        assertFalse(vm.state.value.searchFailed)

        // Server error maps to empty results + searchFailed flag.
        vm.setQuery("fail")
        advanceTimeBy(150)
        runCurrent()
        assertEquals(emptyList<String>(), vm.state.value.results)
        assertTrue(vm.state.value.searchFailed)
    }

    @Test
    fun `preview maps markdown, code, html as code, diff, binary safety, 413, 415, 404, truncation, refresh, back, and initial file`() = runBlocking {
        Dispatchers.setMain(UnconfinedTestDispatcher())

        var textLoads = 0
        val hugeText = (1..(MAX_PREVIEW_LINES + 50)).joinToString("\n") { "line-$it" }
        val api = fakeApi { request ->
            when {
                request.url.encodedPath.endsWith("/files") -> jsonResponse(request, """{"entries":[]}""")
                request.url.encodedPath.endsWith("/preview") -> {
                    when (request.url.queryParameter("path")) {
                        "README.md" -> {
                            textLoads++
                            rawResponse(request, "hello v$textLoads".toByteArray(), "text/plain")
                        }
                        "index.html" -> rawResponse(request, "<h1>Bangent</h1>".toByteArray(), "text/html")
                        "patch.diff" -> rawResponse(request, "--- a/x.kt\n+++ b/x.kt\n+val ok = true".toByteArray(), "text/plain")
                        "long.log" -> rawResponse(request, hugeText.toByteArray(), "text/plain")
                        "sneaky.txt" -> rawResponse(request, byteArrayOf(0x41, 0x00, 0x42), "text/plain")
                        "huge.log" -> jsonResponse(request, """{"code":"too-large","message":"too large"}""", code = 413)
                        "blob.bin" -> jsonResponse(request, """{"code":"binary","message":"binary"}""", code = 415)
                        "missing.kt" -> jsonResponse(request, """{"code":"not-found","message":"missing"}""", code = 404)
                        "archive.tar" -> rawResponse(request, byteArrayOf(0, 1, 2), "application/octet-stream")
                        "report.pdf" -> rawResponse(request, "%PDF-1.7\n".toByteArray(), "application/pdf")
                        else -> jsonResponse(request, """{"code":"not-found","message":"missing"}""", code = 404)
                    }
                }
                else -> jsonResponse(request, "{}")
            }
        }

        val vm = createViewModel(api, sessionId = "s1", initial = "README.md")
        assertEquals(
            FileContent.Text(
                text = "hello v1",
                kind = TextPreviewKind.Markdown,
                language = "markdown",
                totalLines = 1,
                shownLines = 1,
                totalBytes = "hello v1".length,
                truncated = false,
            ),
            vm.awaitContent(),
        )
        assertEquals("README.md", vm.state.value.viewing)

        vm.refresh()
        assertEquals(
            FileContent.Text(
                text = "hello v2",
                kind = TextPreviewKind.Markdown,
                language = "markdown",
                totalLines = 1,
                shownLines = 1,
                totalBytes = "hello v2".length,
                truncated = false,
            ),
            vm.awaitContent(),
        )

        vm.open("index.html")
        assertEquals(
            FileContent.Text(
                text = "<h1>Bangent</h1>",
                kind = TextPreviewKind.Code,
                language = "html",
                totalLines = 1,
                shownLines = 1,
                totalBytes = "<h1>Bangent</h1>".length,
                truncated = false,
            ),
            vm.awaitContent(),
        )

        vm.open("patch.diff")
        val diff = vm.awaitContent() as FileContent.Text
        assertEquals(TextPreviewKind.Diff, diff.kind)
        assertEquals("diff", diff.language)

        vm.open("long.log")
        val truncated = vm.awaitContent() as FileContent.Text
        assertTrue(truncated.truncated)
        assertEquals(MAX_PREVIEW_LINES, truncated.shownLines)
        assertEquals(MAX_PREVIEW_LINES + 50, truncated.totalLines)

        vm.open("sneaky.txt")
        assertEquals(FileContent.Failed(R.string.files_binary), vm.awaitContent())

        vm.open("huge.log")
        assertEquals(FileContent.Failed(R.string.files_too_large), vm.awaitContent())

        vm.open("blob.bin")
        assertEquals(FileContent.Failed(R.string.files_binary), vm.awaitContent())

        vm.open("missing.kt")
        assertEquals(FileContent.Failed(R.string.files_unavailable), vm.awaitContent())

        vm.open("archive.tar")
        assertEquals(FileContent.Failed(R.string.files_binary), vm.awaitContent())

        vm.open("report.pdf")
        assertEquals(FileContent.Failed(R.string.files_unavailable), vm.awaitContent())

        vm.back()
        assertNull(vm.state.value.viewing)
        assertEquals(FileContent.Loading, vm.state.value.content)
    }

    private suspend fun FilesViewModel.awaitContent(): FileContent =
        withTimeout(5_000) { state.first { it.content !is FileContent.Loading }.content }

    private fun createViewModel(api: ApiClient, sessionId: String, initial: String?): FilesViewModel {
        val store = ViewModelStore().also { stores += it }
        val factory = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>): T =
                FilesViewModel(api, sessionId = sessionId, initial = initial) as T
        }
        val vm = ViewModelProvider(store, factory)[FilesViewModel::class.java]
        vm.viewModelScope.coroutineContext[Job]?.let { viewModelJobs += it }
        return vm
    }

    private fun fakeApi(handler: (Request) -> Response): ApiClient {
        val http = OkHttpClient.Builder()
            .dispatcher(Dispatcher(DirectExecutorService()))
            .addInterceptor(Interceptor { chain -> handler(chain.request()) })
            .build()
            .also { httpClients += it }
        return ApiClient("http://host:3000/".toHttpUrl(), http, http, { "csrf" }) {}
    }

    private fun jsonResponse(request: Request, body: String, code: Int = 200): Response =
        rawResponse(request, body.toByteArray(), "application/json", code)

    private fun rawResponse(request: Request, bytes: ByteArray, mediaType: String, code: Int = 200): Response =
        Response.Builder()
            .request(request)
            .protocol(Protocol.HTTP_1_1)
            .code(code)
            .message(if (code in 200..299) "OK" else "ERR")
            .body(bytes.toResponseBody(mediaType.toMediaType()))
            .build()

    private class DirectExecutorService : AbstractExecutorService() {
        private var stopped = false
        override fun shutdown() {
            stopped = true
        }
        override fun shutdownNow(): List<Runnable> {
            stopped = true
            return emptyList()
        }
        override fun isShutdown(): Boolean = stopped
        override fun isTerminated(): Boolean = stopped
        override fun awaitTermination(timeout: Long, unit: TimeUnit): Boolean = true
        override fun execute(command: Runnable) = command.run()
    }
}
