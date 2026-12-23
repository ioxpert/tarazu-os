package com.ioxpert.tarazu.tenancy;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;

class ClientAddressTest {

	private static String of(String trusted, String caller, String... forwarded) {
		var req = new MockHttpServletRequest();
		req.setRemoteAddr(caller);
		for (String f : forwarded) {
			req.addHeader("X-Forwarded-For", f);
		}
		return new ClientAddress(trusted).of(req);
	}

	@Test
	void aForgedForwardedHeaderIsIgnored() {
		assertThat(of("", "203.0.113.9", "198.51.100.1")).isEqualTo("203.0.113.9");
		assertThat(of("10.0.0.0/8", "203.0.113.9", "198.51.100.1")).as("the caller is not our proxy").isEqualTo("203.0.113.9");
		// the client wrote the first entry itself; our proxy added the last one
		assertThat(of("10.0.0.0/8", "10.1.2.3", "1.1.1.1, 198.51.100.7")).isEqualTo("198.51.100.7");
	}

	@Test
	void aHeaderFromOurProxyIsUsed() {
		assertThat(of("10.0.0.0/8", "10.1.2.3", "198.51.100.7")).isEqualTo("198.51.100.7");
		assertThat(of("10.0.0.0/8, 192.0.2.5", "10.1.2.3", "198.51.100.7, 192.0.2.5")).as("two proxies").isEqualTo("198.51.100.7");
		assertThat(of("10.0.0.0/8", "10.1.2.3", "198.51.100.7", "10.9.9.9")).as("two headers are one list").isEqualTo("198.51.100.7");
		assertThat(of("10.0.0.0/8", "10.1.2.3", "198.51.100.7:51234")).as("some proxies add the port").isEqualTo("198.51.100.7");
		assertThat(of("::1", "::1", "[2001:db8:1:2:3:4:5:6]:443")).isEqualTo("2001:db8:1:2::/64");
	}

	@Test
	void withNothingUsableTheProxyItselfCounts() {
		assertThat(of("10.0.0.0/8", "10.1.2.3")).isEqualTo("10.1.2.3");
		assertThat(of("10.0.0.0/8", "10.1.2.3", "evil.example.com")).as("a name is never looked up").isEqualTo("10.1.2.3");
	}

	@Test
	void anIpv6CustomerIsOneNetworkNotManyAddresses() {
		assertThat(of("", "2001:db8:1:2:aaaa::1")).isEqualTo(of("", "2001:0db8:0001:0002:bbbb::2"));
		assertThat(of("", "2001:db8:1:3::1")).isNotEqualTo(of("", "2001:db8:1:2::1"));
		assertThat(of("", "::ffff:203.0.113.9")).isEqualTo("203.0.113.9");
	}

	@Test
	void anIpv6CustomerAlsoHasAWiderNetwork() {
		assertThat(ClientAddress.widerNetwork(of("", "2001:db8:1:2::1"))).isEqualTo("2001:db8:1::/48");
		assertThat(ClientAddress.widerNetwork(of("", "2001:db8:1:ffff::1"))).isEqualTo("2001:db8:1::/48");
		assertThat(ClientAddress.widerNetwork("203.0.113.9")).isNull();
		assertThat(ClientAddress.widerNetwork("unknown")).isNull();
	}

	@Test
	void aMistypedProxyListStopsTheStart() {
		assertThatThrownBy(() -> new ClientAddress("10.0.0.0/99")).isInstanceOf(IllegalArgumentException.class);
		assertThatThrownBy(() -> new ClientAddress("my-proxy")).isInstanceOf(IllegalArgumentException.class);
	}
}
