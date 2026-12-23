package com.ioxpert.tarazu.syncgateway;

import java.util.List;
import java.util.UUID;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/** Owner/manager review and recovery of rejected operations (ADR 0013). */
@RestController
@RequestMapping("/v1/sync/rejections")
class RejectionController {

	record ReapplyRequest(JsonNode payloadPatch, @NotBlank @Size(max = 500) String reason,
			@Pattern(regexp = "rejected|dismissed") String expectedStatus) {
	}

	record DismissRequest(@NotBlank @Size(max = 500) String reason) {
	}

	private final RejectionService service;

	RejectionController(RejectionService service) {
		this.service = service;
	}

	@GetMapping
	List<RejectionService.RejectionView> list(@RequestParam(defaultValue = "50") int limit) {
		return service.list(limit);
	}

	@PostMapping("/{operationId}/reapply")
	UploadResponse.OperationResult reapply(@PathVariable UUID operationId, @Valid @RequestBody ReapplyRequest body) {
		// it can now wake stock and khata entries, whose hot rows a concurrent upload may hold
		return SyncUploadService.retrying(() -> service.reapply(operationId, body.payloadPatch(), body.reason(), body.expectedStatus()));
	}

	@PostMapping("/{operationId}/dismiss")
	@ResponseStatus(HttpStatus.NO_CONTENT)
	void dismiss(@PathVariable UUID operationId, @Valid @RequestBody DismissRequest body) {
		service.dismiss(operationId, body.reason());
	}
}
