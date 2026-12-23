package com.ioxpert.tarazu.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import java.util.Map;
import java.util.UUID;

import com.ioxpert.tarazu.AdminSql;
import com.ioxpert.tarazu.ApiIT;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.env.Environment;
import org.springframework.http.MediaType;

/** Codes are limited by contact, by address and overall (ADR 0007), so one person cannot use them up for everybody. */
class OtpLimitsIT extends ApiIT {

	private static final String HOME = "203.0.113.10";
	private static final String OTHER = "203.0.113.20";

	@Autowired OtpSettings settings;
	@Autowired Environment env;

	@BeforeEach
	void fresh() {
		AdminSql.of(env).update("DELETE FROM otp_throttle");
	}

	@AfterEach
	void restore() {
		settings.setMaxPerHour(1000);
		settings.setMaxPerAddress(100_000);
		settings.setMaxOverall(100_000);
	}

	private static String someone() {
		return "limit-" + UUID.randomUUID() + "@example.in";
	}

	/** Status of asking for a login code; unknown contacts are answered (and counted) the same way. */
	private int ask(String contact, String address) throws Exception {
		return mvc.perform(post("/v1/auth/login/start").with(r -> {
			r.setRemoteAddr(address);
			return r;
		}).contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsString(Map.of("channel", "email", "contact", contact))))
				.andReturn().getResponse().getStatus();
	}

	@Test
	void oneAddressIsStoppedWhileAnotherContinues() throws Exception {
		settings.setMaxPerAddress(3);
		for (int i = 0; i < 3; i++) {
			assertThat(ask(someone(), HOME)).isEqualTo(202);
		}
		assertThat(ask(someone(), HOME)).isEqualTo(429);
		assertThat(ask(someone(), OTHER)).isEqualTo(202);
	}

	@Test
	void aBlockedAddressDoesNotUseUpTheContactsAllowance() throws Exception {
		settings.setMaxPerAddress(1);
		settings.setMaxPerHour(1);
		settings.setMaxOverall(2);
		String victim = someone();
		assertThat(ask(someone(), HOME)).isEqualTo(202);
		for (int i = 0; i < 5; i++) {
			assertThat(ask(victim, HOME)).isEqualTo(429);
		}
		assertThat(ask(victim, OTHER)).as("neither their own nor the overall allowance was spent").isEqualTo(202);
		assertThat(ask(victim, "203.0.113.30")).isEqualTo(429);
	}

	/** A home line gets 256 or more /64 networks; together they must not spend what every shop shares. */
	@Test
	void oneIpv6CustomerWithManyNetworksIsStoppedWhileOthersContinue() throws Exception {
		settings.setMaxPerAddress(1);
		int accepted = 0;
		for (int i = 0; i < 8; i++) {
			accepted += ask(someone(), "2001:db8:1:" + i + "::1") == 202 ? 1 : 0;
		}
		assertThat(accepted).isEqualTo(4);
		assertThat(ask(someone(), "2001:db8:2:1::1")).isEqualTo(202);
	}

	@Test
	void aRefusedResendLeavesTheCodeInHandWorking() throws Exception {
		String contact = someone();
		var started = mvc.perform(post("/v1/auth/signup/start").contentType(MediaType.APPLICATION_JSON)
				.content(json.writeValueAsString(Map.of("ownerName", "A", "businessName", "B", "email", contact)))).andReturn();
		String token = json.readTree(started.getResponse().getContentAsString()).get("signupToken").asString();
		String code = CapturingOtpSender.lastCode(com.ioxpert.tarazu.identity.ContactDirectory.Channel.EMAIL, contact);
		settings.setMaxPerAddress(1);
		assertThat(mvc.perform(post("/v1/auth/signup/resend").contentType(MediaType.APPLICATION_JSON)
				.content(json.writeValueAsString(Map.of("signupToken", token, "channel", "email")))).andReturn().getResponse().getStatus()).isEqualTo(429);
		assertThat(mvc.perform(post("/v1/auth/signup/verify").contentType(MediaType.APPLICATION_JSON)
				.content(json.writeValueAsString(Map.of("signupToken", token, "channel", "email", "code", code)))).andReturn().getResponse().getStatus()).isEqualTo(200);
	}

	@Test
	void theOverallLimitStopsSending() throws Exception {
		settings.setMaxOverall(2);
		assertThat(ask(someone(), HOME)).isEqualTo(202);
		assertThat(ask(someone(), OTHER)).isEqualTo(202);
		assertThat(ask(someone(), "203.0.113.30")).isEqualTo(429);
	}

	@Test
	void aPairingFailureDoesNotEraseOtpCounters() throws Exception {
		settings.setMaxPerHour(1);
		String contact = someone();
		assertThat(ask(contact, HOME)).isEqualTo(202);
		// 25 minutes into the hour a pairing failure (10 minute window) cleans up
		AdminSql.of(env).update("UPDATE otp_throttle SET window_start = window_start - interval '25 minutes'");
		mvc.perform(post("/v1/pairing/redeem").contentType(MediaType.APPLICATION_JSON)
				.content(json.writeValueAsString(Map.of("code", "AAAA-AAAB", "deviceId", UUID.randomUUID(), "secret", "a".repeat(43)))));
		AdminSql.of(env).update("UPDATE otp_throttle SET window_start = window_start + interval '25 minutes'");
		assertThat(ask(contact, HOME)).isEqualTo(429);
	}

	@Test
	void addressesAreKeptOnlyAsHashesAndForTwoDays() throws Exception {
		ask(someone(), HOME);
		var admin = AdminSql.of(env);
		assertThat(admin.queryForObject("SELECT count(*) FROM otp_throttle WHERE length(contact_hash) = 32", Long.class)).isEqualTo(3);
		admin.update("UPDATE otp_throttle SET window_start = now() - interval '3 days'");
		ask(someone(), HOME);
		assertThat(admin.queryForObject("SELECT count(*) FROM otp_throttle", Long.class)).isEqualTo(3);
	}
}
