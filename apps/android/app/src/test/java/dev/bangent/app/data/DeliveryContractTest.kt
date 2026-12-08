package dev.bangent.app.data

import java.io.File
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Test

/** Replays `packages/sdk/test/delivery-scenarios.json`, the delivery rules the web client's tests replay too (ADR 0031). */
class DeliveryContractTest {
    private val contract: JsonObject by lazy {
        val path = "packages/sdk/test/delivery-scenarios.json"
        val file = generateSequence(File(System.getProperty("user.dir")).absoluteFile) { it.parentFile }
            .map { File(it, path) }
            .firstOrNull { it.isFile }
            ?: error("$path not found above ${System.getProperty("user.dir")}")
        Json.parseToJsonElement(file.readText()).jsonObject
    }

    @Test
    fun `its backoff is the client default`() {
        assertEquals(DELIVERY_BACKOFF_MS, contract.getValue("backoff").jsonArray.map { it.jsonPrimitive.long })
    }

    @Test
    fun `every scenario ends as the contract says`() = runBlocking {
        val backoff = contract.getValue("backoff").jsonArray.map { it.jsonPrimitive.long }
        for (element in contract.getValue("scenarios").jsonArray) {
            val scenario = element.jsonObject
            val name = scenario.getValue("name").jsonPrimitive.content
            val attempts = scenario.getValue("attempts").jsonArray.map { it.jsonObject }
            val receivedAfter = scenario["receivedAfter"]?.jsonPrimitive?.int
            val expected = scenario.getValue("expect").jsonObject
            var made = 0
            val waits = mutableListOf<Long>()
            val result = deliver(
                backoff = backoff,
                received = { receivedAfter != null && made >= receivedAfter },
                sleep = { waits += it },
            ) { outcome(attempts.getOrNull(made++)) }
            val status = when (result) {
                is Delivery.Delivered -> "delivered"
                is Delivery.Refused -> "refused"
                is Delivery.Undelivered -> "undelivered"
            }
            assertEquals(name, expected.getValue("status").jsonPrimitive.content, status)
            assertEquals(name, expected.getValue("attempts").jsonPrimitive.int, made)
            assertEquals(name, expected.getValue("waits").jsonArray.map { it.jsonPrimitive.long }, waits)
            expected["code"]?.let { code ->
                assertEquals(name, code.jsonPrimitive.content, ((result as Delivery.Refused).failure as AppFailure.Http).code)
            }
        }
    }

    private fun outcome(attempt: JsonObject?): String {
        if (attempt?.get("answer") != null) return "answer"
        val status = attempt?.get("status")?.jsonPrimitive?.int ?: throw AppFailure.Network("connection reset")
        // The client names a 4xx without the server's error body `http-<status>`, as `ApiClient` does.
        val code = attempt["code"]?.jsonPrimitive?.content ?: "http-$status"
        throw AppFailure.Http(status, code, code)
    }
}
