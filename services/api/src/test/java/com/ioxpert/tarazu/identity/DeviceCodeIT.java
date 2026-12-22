package com.ioxpert.tarazu.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.ArrayList;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.Executors;

import com.ioxpert.tarazu.ApiIT;
import com.ioxpert.tarazu.Seed;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.JsonNode;

/** Every device gets a short counter code, unique in its tenant; document numbers are built from it (ADR 0020). */
class DeviceCodeIT extends ApiIT {

	private MockHttpServletRequestBuilder asOwner(MockHttpServletRequestBuilder req, Seed seed) {
		return req.header("X-Tenant-Id", seed.tenant()).header("X-Staff-Id", seed.owner()).contentType(MediaType.APPLICATION_JSON);
	}

	private JsonNode register(Seed seed, UUID device) throws Exception {
		var res = mvc.perform(asOwner(put("/v1/identity/devices/" + device), seed)
				.content(json.writeValueAsString(Map.of("storeId", seed.store(), "label", "Phone"))))
				.andExpect(status().is2xxSuccessful()).andReturn();
		return json.readTree(res.getResponse().getContentAsString());
	}

	/** seedTenant() already holds devices, so codes are compared with what the tenant had before. */
	private int devices(Seed seed) {
		return (int) count(seed, "SELECT count(*) FROM device");
	}

	private static String code(int index) {
		return "" + (char) ('A' + index / 99) + (index % 99 + 1);
	}

	@Test
	void deviceCodesAreSequentialAndUniquePerTenant() throws Exception {
		Seed a = seedTenant();
		Seed b = seedTenant();
		int before = devices(a);
		assertThat(register(a, UUID.randomUUID()).get("code").asString()).isEqualTo(code(before));
		assertThat(register(a, UUID.randomUUID()).get("code").asString()).isEqualTo(code(before + 1));
		assertThat(register(b, UUID.randomUUID()).get("code").asString()).isEqualTo(code(before));
		assertThat(count(a, "SELECT count(*) - count(DISTINCT code) FROM device")).isZero();
	}

	@Test
	void registerReplayReturnsTheSameCode() throws Exception {
		Seed seed = seedTenant();
		UUID device = UUID.randomUUID();
		String first = register(seed, device).get("code").asString();
		assertThat(register(seed, device).get("code").asString()).isEqualTo(first);
	}

	@Test
	void concurrentRegistrationsGetDifferentCodes() throws Exception {
		Seed seed = seedTenant();
		var calls = new ArrayList<Callable<String>>();
		for (int i = 0; i < 8; i++) {
			calls.add(() -> register(seed, UUID.randomUUID()).get("code").asString());
		}
		try (var pool = Executors.newFixedThreadPool(8)) {
			var codes = new ArrayList<String>();
			for (var f : pool.invokeAll(calls)) {
				codes.add(f.get());
			}
			assertThat(codes).doesNotHaveDuplicates().hasSize(8);
		}
	}

	@Test
	void redeemAndMeReturnTheCode() throws Exception {
		Seed seed = seedTenant();
		var created = mvc.perform(asOwner(post("/v1/identity/device-pairings"), seed)
				.content(json.writeValueAsString(Map.of("storeId", seed.store())))).andExpect(status().isCreated()).andReturn();
		String pairing = json.readTree(created.getResponse().getContentAsString()).get("code").asString();
		var redeem = post("/v1/pairing/redeem").contentType(MediaType.APPLICATION_JSON)
				.content(json.writeValueAsString(Map.of("code", pairing, "deviceId", UUID.randomUUID(), "secret", "s".repeat(43))));
		var paired = json.readTree(mvc.perform(redeem).andExpect(status().isCreated()).andReturn().getResponse().getContentAsString());
		String code = paired.get("deviceCode").asString();
		assertThat(code).matches("[A-Z][1-9][0-9]?");

		var me = mvc.perform(get("/v1/identity/me").header("Authorization", "Bearer " + paired.get("token").asString()))
				.andExpect(status().isOk()).andReturn();
		assertThat(json.readTree(me.getResponse().getContentAsString()).get("deviceCode").asString()).isEqualTo(code);
	}

	@Test
	void revokedDevicesKeepTheirCode() throws Exception {
		Seed seed = seedTenant();
		UUID device = UUID.randomUUID();
		String first = register(seed, device).get("code").asString();
		mvc.perform(asOwner(post("/v1/identity/devices/" + device + "/revoke"), seed).content("{\"reason\":\"lost\"}"))
				.andExpect(status().isNoContent());
		assertThat(register(seed, UUID.randomUUID()).get("code").asString()).isNotEqualTo(first);
	}
}
