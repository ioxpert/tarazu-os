package com.ioxpert.tarazu.identity;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.Map;
import java.util.UUID;

import com.ioxpert.tarazu.AdminSql;
import com.ioxpert.tarazu.ApiIT;
import com.ioxpert.tarazu.Seed;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.env.Environment;
import org.springframework.http.MediaType;
import org.springframework.test.context.TestPropertySource;

/** The budget of wrong codes, per address and overall (ADR 0015): a guesser is stopped, others are not. Own context: 3 and 5. */
@TestPropertySource(properties = { "tarazu.pairing.max-failures-per-address=3", "tarazu.pairing.max-failures=5" })
class PairingBudgetIT extends ApiIT {

	@Autowired Environment env;

	@BeforeEach
	void freshBudget() {
		AdminSql.of(env).update("DELETE FROM otp_throttle");
	}

	private org.springframework.test.web.servlet.ResultActions redeem(String code) throws Exception {
		return redeem(code, "203.0.113.1");
	}

	private org.springframework.test.web.servlet.ResultActions redeem(String code, String address) throws Exception {
		return mvc.perform(post("/v1/pairing/redeem").with(r -> {
			r.setRemoteAddr(address);
			return r;
		}).contentType(MediaType.APPLICATION_JSON)
				.content(json.writeValueAsString(Map.of("code", code, "deviceId", UUID.randomUUID(), "secret", "a".repeat(43)))));
	}

	private String newCode() throws Exception {
		Seed seed = seedTenant();
		var created = mvc.perform(post("/v1/identity/device-pairings").header("X-Tenant-Id", seed.tenant()).header("X-Staff-Id", seed.owner())
				.contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsString(Map.of("storeId", seed.store()))))
				.andExpect(status().isCreated()).andReturn();
		return json.readTree(created.getResponse().getContentAsString()).get("code").asString();
	}

	@Test
	void oneAddressCannotBlockPairingForOthers() throws Exception {
		String code = newCode();
		for (int i = 0; i < 12; i++) {
			redeem("CCCC-CCC" + "ABCDEFGHJKLM".charAt(i)).andExpect(i < 3 ? status().isNotFound() : status().isTooManyRequests());
		}
		redeem(code, "203.0.113.2").andExpect(status().isCreated());
	}

	@Test
	void manyIpv6NetworksOfOneCustomerCountTogether() throws Exception {
		for (int i = 0; i < 3; i++) {
			redeem("EEEE-EEE" + "ABC".charAt(i), "2001:db8:1:" + i + "::1").andExpect(status().isNotFound());
		}
		org.assertj.core.api.Assertions.assertThat(AdminSql.of(env).queryForObject("SELECT max(hits) FROM otp_throttle", Integer.class)).isEqualTo(3);
		org.assertj.core.api.Assertions.assertThat(AdminSql.of(env).queryForObject("SELECT count(*) FROM otp_throttle WHERE hits = 3", Integer.class))
				.as("the overall row and the row of the wider network").isEqualTo(2);
	}

	@Test
	void manyAddressesTogetherAreStoppedByTheOverallBudget() throws Exception {
		String code = newCode();
		for (int i = 0; i < 5; i++) {
			redeem("DDDD-DDD" + "ABCDE".charAt(i), "203.0.113.1" + i).andExpect(status().isNotFound());
		}
		redeem(code, "203.0.113.99").andExpect(status().isTooManyRequests());
	}

	@Test
	void afterTheBudgetOfWrongCodesEvenARightCodeWaitsUntilTheWindowPasses() throws Exception {
		String code = newCode();
		for (int i = 0; i < 3; i++) {
			redeem("AAAA-AAA" + "ABCD".charAt(i)).andExpect(status().isNotFound());
		}
		// input that cannot be a code never spends budget
		redeem("nope").andExpect(status().isNotFound());
		redeem("AAAA-AAAA").andExpect(status().isTooManyRequests()).andExpect(jsonPath("$.code").value("too_many_requests"));
		redeem(code).andExpect(status().isTooManyRequests());

		AdminSql.of(env).update("DELETE FROM otp_throttle");
		redeem(code).andExpect(status().isCreated());
	}

	@Test
	void aParallelBurstOfWrongGuessesCannotOvershootTheBudget() throws Exception {
		var pool = java.util.concurrent.Executors.newFixedThreadPool(12);
		try {
			var results = new java.util.ArrayList<java.util.concurrent.Future<Integer>>();
			for (int i = 0; i < 24; i++) {
				String guess = "BBBB-BBB" + "ABCDEFGHJKLMNPQRSTUVWXYZ".charAt(i);
				results.add(pool.submit(() -> redeem(guess).andReturn().getResponse().getStatus()));
			}
			int notFound = 0;
			for (var r : results) {
				if (r.get() == 404) {
					notFound++;
				}
			}
			org.assertj.core.api.Assertions.assertThat(notFound).as("only the budget's worth of guesses were actually tried").isEqualTo(3);
		}
		finally {
			pool.shutdownNow();
		}
	}
}
