// SPDX-License-Identifier: AGPL-3.0
pragma solidity ^0.8.24;

/**
 * One token that can behave like each kind Paylix accepts. Its settings live in
 * storage, set by `init`, so the code can be placed at the address the real
 * token has. Local chains only: anybody can mint.
 */
contract LabToken {
    /// PERMIT2: no permit of its own, and like USDT it returns nothing from
    /// transfers and refuses to change a non-zero allowance.
    enum Kind { EIP2612, DAI, PERMIT2 }

    string public name;
    string public symbol;
    string public version;
    uint8 public decimals;
    Kind public kind;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    mapping(address => uint256) public nonces;
    mapping(address => bool) public blocked;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    function init(string calldata name_, string calldata symbol_, string calldata version_, uint8 decimals_, Kind kind_)
        external
    {
        (name, symbol, version, decimals, kind) = (name_, symbol_, version_, decimals_, kind_);
    }

    function mint(address to, uint256 value) external {
        totalSupply += value;
        balanceOf[to] += value;
        emit Transfer(address(0), to, value);
    }

    function setBlocked(address account, bool value) external {
        blocked[account] = value;
    }

    function transfer(address to, uint256 value) external returns (bool) {
        _move(msg.sender, to, value);
        return _done();
    }

    function transferFrom(address from, address to, uint256 value) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) {
            require(allowed >= value, "allowance too low");
            allowance[from][msg.sender] = allowed - value;
        }
        _move(from, to, value);
        return _done();
    }

    function approve(address spender, uint256 value) external returns (bool) {
        if (kind == Kind.PERMIT2) require(value == 0 || allowance[msg.sender][spender] == 0, "reset allowance first");
        _approve(msg.sender, spender, value);
        return _done();
    }

    function DOMAIN_SEPARATOR() public view returns (bytes32) {
        return keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256(bytes(name)),
                keccak256(bytes(version)),
                block.chainid,
                address(this)
            )
        );
    }

    function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s)
        external
    {
        require(kind == Kind.EIP2612, "no permit");
        require(block.timestamp <= deadline, "permit expired");
        bytes32 h = keccak256(
            abi.encode(
                keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"),
                owner, spender, value, nonces[owner]++, deadline
            )
        );
        _verify(owner, h, v, r, s);
        _approve(owner, spender, value);
    }

    function permit(address holder, address spender, uint256 nonce, uint256 expiry, bool allowed, uint8 v, bytes32 r, bytes32 s)
        external
    {
        require(kind == Kind.DAI, "no permit");
        require(expiry == 0 || block.timestamp <= expiry, "Dai/permit-expired");
        require(nonce == nonces[holder]++, "Dai/invalid-nonce");
        bytes32 h = keccak256(
            abi.encode(
                keccak256("Permit(address holder,address spender,uint256 nonce,uint256 expiry,bool allowed)"),
                holder, spender, nonce, expiry, allowed
            )
        );
        _verify(holder, h, v, r, s);
        _approve(holder, spender, allowed ? type(uint256).max : 0);
    }

    function _verify(address signer, bytes32 structHash, uint8 v, bytes32 r, bytes32 s) private view {
        address who = ecrecover(keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR(), structHash)), v, r, s);
        require(who != address(0) && who == signer, "invalid permit");
    }

    function _approve(address owner, address spender, uint256 value) private {
        allowance[owner][spender] = value;
        emit Approval(owner, spender, value);
    }

    function _move(address from, address to, uint256 value) private {
        require(!blocked[from] && !blocked[to], "Blacklistable: account is blacklisted");
        require(balanceOf[from] >= value, "balance too low");
        balanceOf[from] -= value;
        balanceOf[to] += value;
        emit Transfer(from, to, value);
    }

    function _done() private view returns (bool) {
        if (kind == Kind.PERMIT2) {
            assembly {
                return(0, 0)
            }
        }
        return true;
    }
}
