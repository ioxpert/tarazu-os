package com.ioxpert.tarazu.syncgateway;

import java.util.Set;

/**
 * Stock and khata entries name the document they belong to ({@code refType}, {@code refId}). They must not reach the
 * books before it does: a rejected bill would otherwise still debit the customer.
 */
public final class DocumentRefs {

	private DocumentRefs() {
	}

	/** Waits for the named document when its type is one of {@code types}; any other or missing reference is only a note. */
	public static void requireParent(OperationContext ctx, Payload payload, Set<String> types) {
		String type = payload.optText("refType").orElse(null);
		if (type != null && types.contains(type)) {
			payload.optUuid("refId").ifPresent(id -> ctx.require(type, id));
		}
	}
}
