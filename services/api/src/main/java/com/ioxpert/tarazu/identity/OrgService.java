package com.ioxpert.tarazu.identity;

import java.util.Map;
import java.util.UUID;

import com.ioxpert.tarazu.tenancy.ApiException;
import com.ioxpert.tarazu.tenancy.TenantContext;
import com.ioxpert.tarazu.tenancy.TenantSession;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** The tenant hierarchy below the tenant: business and store. */
@Service
class OrgService {

	record BusinessView(UUID id, String name, String gstMode, String gstin, String stateCode, String upiVpa, String address, String phone) {
	}

	record StoreView(UUID id, UUID businessId, String name) {
	}

	private final JdbcClient jdbc;
	private final TenantSession tenantSession;
	private final AccessPolicy access;
	private final AuditLog audit;

	OrgService(JdbcClient jdbc, TenantSession tenantSession, AccessPolicy access, AuditLog audit) {
		this.jdbc = jdbc;
		this.tenantSession = tenantSession;
		this.access = access;
		this.audit = audit;
	}

	@Transactional
	BusinessView upsertBusiness(UUID id, String name, String gstMode, String gstin, String stateCode, String upiVpa,
			String address, String phone) {
		tenantSession.bindCurrentTenant();
		access.require(Permission.SETTINGS_MANAGE);
		if (!"non_gst".equals(gstMode) && gstin == null) {
			throw ApiException.unprocessable("gstin_required", "A GST registered or composition shop needs its GSTIN");
		}
		var tenant = TenantContext.require().value();
		record Before(String gstMode, String upiVpa) {
		}
		Before before = jdbc.sql("SELECT gst_mode, upi_vpa FROM business WHERE id = :id").param("id", id)
				.query((rs, n) -> new Before(rs.getString("gst_mode"), rs.getString("upi_vpa"))).optional().orElse(null);
		try {
			jdbc.sql("""
					INSERT INTO business (id, tenant_id, name, gst_mode, gstin, state_code, upi_vpa, address, phone)
					VALUES (:id, :tenant, :name, :mode, :gstin, :state, :upi, :address, :phone)
					ON CONFLICT (tenant_id, id) DO UPDATE SET name = EXCLUDED.name, gst_mode = EXCLUDED.gst_mode,
					       gstin = EXCLUDED.gstin, state_code = EXCLUDED.state_code, upi_vpa = EXCLUDED.upi_vpa,
					       address = EXCLUDED.address, phone = EXCLUDED.phone
					""").param("id", id).param("tenant", tenant).param("name", name).param("mode", gstMode)
					.param("gstin", gstin).param("state", stateCode).param("upi", upiVpa)
					.param("address", address).param("phone", phone).update();
		}
		catch (DataIntegrityViolationException ex) {
			throw ApiException.conflict("id_conflict", "Business id is not available");
		}
		if (before == null || !before.gstMode().equals(gstMode)) {
			audit.record(AuditLog.Entry.of("business.gst_mode_set", "business", id, null)
					.withDetails(Map.of("from", before == null ? "null" : before.gstMode(), "to", gstMode)));
		}
		// Payments are collected on this address (printed on receipts, encoded in the QR): every change is audited.
		String vpaBefore = before == null ? null : before.upiVpa();
		if (!java.util.Objects.equals(vpaBefore, upiVpa)) {
			audit.record(AuditLog.Entry.of("business.upi_vpa_set", "business", id, null)
					.withDetails(Map.of("from", String.valueOf(vpaBefore), "to", String.valueOf(upiVpa))));
		}
		return new BusinessView(id, name, gstMode, gstin, stateCode, upiVpa, address, phone);
	}

	@Transactional(readOnly = true)
	java.util.List<StoreView> listStores() {
		tenantSession.bindCurrentTenant();
		access.require(Permission.DEVICE_MANAGE);
		return jdbc.sql("SELECT id, business_id, name FROM store ORDER BY created_at")
				.query((rs, n) -> new StoreView(rs.getObject("id", UUID.class), rs.getObject("business_id", UUID.class), rs.getString("name"))).list();
	}

	@Transactional
	StoreView upsertStore(UUID id, UUID businessId, String name) {
		tenantSession.bindCurrentTenant();
		access.require(Permission.SETTINGS_MANAGE);
		var tenant = TenantContext.require().value();
		int written;
		try {
			written = jdbc.sql("""
					INSERT INTO store (id, tenant_id, business_id, name) VALUES (:id, :tenant, :business, :name)
					ON CONFLICT (tenant_id, id) DO UPDATE SET name = EXCLUDED.name
					WHERE store.business_id = EXCLUDED.business_id
					""").param("id", id).param("tenant", tenant).param("business", businessId).param("name", name)
					.update();
		}
		catch (DataIntegrityViolationException ex) {
			throw ApiException.unprocessable("unknown_business", "Business does not exist for this tenant");
		}
		if (written == 0) {
			throw ApiException.conflict("store_business_immutable", "A store cannot move to another business");
		}
		return new StoreView(id, businessId, name);
	}

	/** The store the device belongs to and its business, for GET /me. Requires a bound tenant. */
	record StoreContext(String storeName, BusinessView business) {
	}

	java.util.Optional<StoreContext> storeContext(UUID storeId) {
		return jdbc.sql("""
				SELECT s.name AS store_name, b.id, b.name, b.gst_mode, b.gstin, b.state_code, b.upi_vpa, b.address, b.phone
				FROM store s JOIN business b ON b.tenant_id = s.tenant_id AND b.id = s.business_id
				WHERE s.id = :store
				""").param("store", storeId)
				.query((rs, n) -> new StoreContext(rs.getString("store_name"), new BusinessView(
						rs.getObject("id", UUID.class), rs.getString("name"), rs.getString("gst_mode"),
						rs.getString("gstin"), rs.getString("state_code"), rs.getString("upi_vpa"),
						rs.getString("address"), rs.getString("phone"))))
				.optional();
	}
}
