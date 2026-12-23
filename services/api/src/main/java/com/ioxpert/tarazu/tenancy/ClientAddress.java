package com.ioxpert.tarazu.tenancy;

import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.regex.Pattern;

import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * The address a request came from, for limits on public paths. {@code X-Forwarded-For} is written by whoever sends it, so it
 * counts only when the direct caller is one of {@code TRUSTED_PROXIES} (addresses or CIDR ranges), read from the right up to
 * the first entry that is not one of ours. An IPv6 customer holds a whole /64, so that is what is returned.
 * Personal data: store it only as a keyed hash.
 */
@Component
public class ClientAddress {

	public static final int WIDER_FACTOR = 4;

	private static final String OCTET = "(25[0-5]|2[0-4]\\d|1?\\d?\\d)";
	private static final Pattern IPV4 = Pattern.compile(OCTET + "(\\." + OCTET + "){3}");
	private static final Pattern IPV6 = Pattern.compile("[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*");

	private record Range(byte[] network, int bits) {

		boolean contains(byte[] address) {
			if (address.length != network.length) {
				return false;
			}
			for (int i = 0; i < bits; i++) {
				int mask = 0x80 >> (i % 8);
				if ((address[i / 8] & mask) != (network[i / 8] & mask)) {
					return false;
				}
			}
			return true;
		}
	}

	private final List<Range> trusted;

	public ClientAddress(@Value("${tarazu.trusted-proxies:}") String trustedProxies) {
		this.trusted = Arrays.stream(trustedProxies.split(",")).map(String::trim).filter(s -> !s.isEmpty()).map(ClientAddress::range).toList();
	}

	public String of(HttpServletRequest request) {
		byte[] address = parse(request.getRemoteAddr());
		if (address == null) {
			return "unknown";
		}
		List<String> hops = new ArrayList<>();
		for (String header : Collections.list(request.getHeaders("X-Forwarded-For"))) {
			hops.addAll(Arrays.asList(header.split(",")));
		}
		for (int i = hops.size() - 1; i >= 0 && isTrusted(address); i--) {
			byte[] before = parse(hops.get(i));
			if (before == null) {
				break;
			}
			address = before;
		}
		return display(address);
	}

	/**
	 * The /48 around an IPv6 address given by {@link #of}, null for anything else. One line can hold hundreds of /64 networks,
	 * so a limit per address has to be followed by one on this, {@link #WIDER_FACTOR} times as loose.
	 */
	public static String widerNetwork(String address) {
		if (!address.endsWith(":/64")) {
			return null;
		}
		String[] groups = address.split(":");
		return groups[0] + ":" + groups[1] + ":" + groups[2] + "::/48";
	}

	private boolean isTrusted(byte[] address) {
		return trusted.stream().anyMatch(r -> r.contains(address));
	}

	private static Range range(String text) {
		String[] parts = text.split("/", 2);
		byte[] network = parse(parts[0]);
		int bits = network == null ? -1 : network.length * 8;
		if (network != null && parts.length == 2) {
			bits = parts[1].matches("\\d{1,3}") && Integer.parseInt(parts[1]) <= bits ? Integer.parseInt(parts[1]) : -1;
		}
		if (bits < 0) {
			throw new IllegalArgumentException("tarazu.trusted-proxies: not an address or range: " + text);
		}
		return new Range(network, bits);
	}

	/** Address bytes; null when it is not a literal address (a name is never looked up). Accepts a port, as some proxies add one. */
	private static byte[] parse(String raw) {
		if (raw == null) {
			return null;
		}
		String s = raw.trim();
		if (s.startsWith("[") && s.indexOf(']') > 0) {
			s = s.substring(1, s.indexOf(']'));
		}
		else if (s.indexOf(':') == s.lastIndexOf(':') && s.indexOf(':') > 0) {
			s = s.substring(0, s.indexOf(':'));
		}
		int zone = s.indexOf('%');
		s = zone > 0 ? s.substring(0, zone) : s;
		if (!IPV4.matcher(s).matches() && !IPV6.matcher(s).matches()) {
			return null;
		}
		try {
			return InetAddress.getByName(s).getAddress();
		}
		catch (UnknownHostException ex) {
			return null;
		}
	}

	private static String display(byte[] a) {
		if (a.length == 4) {
			return (a[0] & 0xff) + "." + (a[1] & 0xff) + "." + (a[2] & 0xff) + "." + (a[3] & 0xff);
		}
		StringBuilder sb = new StringBuilder();
		for (int i = 0; i < 8; i += 2) {
			sb.append(Integer.toHexString((a[i] & 0xff) << 8 | a[i + 1] & 0xff)).append(':');
		}
		return sb + ":/64";
	}
}
