// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Bursar/Meryal-inspired on-chain spend mandate registry for Stipend API & MCP keys.
/// Commits per-call, daily, and monthly micro-USD spend envelopes, an expiry timestamp,
/// an allowed-model set hash, and a successor address with an instant kill switch.
contract MandateRegistry {
    struct Mandate {
        address owner;
        address successor;
        uint64 perCallMicro;
        uint64 dailyMicro;
        uint64 monthlyMicro;
        uint64 expiresAt;
        bytes32 modelSetHash;
        bool revoked;
        uint64 updatedAt;
    }

    mapping(bytes32 => Mandate) public mandates;
    uint256 public totalAnchored;

    event MandateSet(
        bytes32 indexed keyHash,
        address indexed owner,
        address successor,
        uint64 perCallMicro,
        uint64 dailyMicro,
        uint64 monthlyMicro,
        uint64 expiresAt,
        bytes32 modelSetHash
    );
    event MandateRevoked(bytes32 indexed keyHash, address indexed by);

    error Zero();
    error NotAuthorized();
    error AlreadyRevoked();
    error BadCaps();

    function setMandate(
        bytes32 keyHash,
        address successor,
        uint64 perCallMicro,
        uint64 dailyMicro,
        uint64 monthlyMicro,
        uint64 expiresAt,
        bytes32 modelSetHash
    ) external {
        if (keyHash == bytes32(0)) revert Zero();
        if (perCallMicro > 0 && dailyMicro > 0 && perCallMicro > dailyMicro) revert BadCaps();
        if (dailyMicro > 0 && monthlyMicro > 0 && dailyMicro > monthlyMicro) revert BadCaps();

        Mandate storage m = mandates[keyHash];
        if (m.owner == address(0)) {
            m.owner = msg.sender;
            totalAnchored += 1;
        } else {
            bool isSucc = m.successor != address(0) && msg.sender == m.successor && m.expiresAt > 0
                && block.timestamp >= m.expiresAt;
            if (msg.sender != m.owner && !isSucc) revert NotAuthorized();
            if (isSucc) m.owner = msg.sender;
        }
        if (m.revoked) revert AlreadyRevoked();

        m.successor = successor;
        m.perCallMicro = perCallMicro;
        m.dailyMicro = dailyMicro;
        m.monthlyMicro = monthlyMicro;
        m.expiresAt = expiresAt;
        m.modelSetHash = modelSetHash;
        m.updatedAt = uint64(block.timestamp);

        emit MandateSet(keyHash, m.owner, successor, perCallMicro, dailyMicro, monthlyMicro, expiresAt, modelSetHash);
    }

    /// Hard kill switch callable by the owner or the named successor at any time.
    function revokeMandate(bytes32 keyHash) external {
        Mandate storage m = mandates[keyHash];
        if (m.owner == address(0)) revert Zero();
        if (msg.sender != m.owner && msg.sender != m.successor) revert NotAuthorized();
        if (m.revoked) revert AlreadyRevoked();
        m.revoked = true;
        m.updatedAt = uint64(block.timestamp);
        emit MandateRevoked(keyHash, msg.sender);
    }

    function isActive(bytes32 keyHash) external view returns (bool) {
        Mandate storage m = mandates[keyHash];
        if (m.owner == address(0) || m.revoked) return false;
        if (m.expiresAt > 0 && block.timestamp >= m.expiresAt) return false;
        return true;
    }
}
