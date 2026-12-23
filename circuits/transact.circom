pragma circom 2.1.6;

include "poseidon.circom";
include "bitify.circom";
include "comparators.circom";
include "switcher.circom";

// Hash roles are kept apart by arity:
//   owner key   Poseidon(1)   parent hash  Poseidon(2)
//   nullifier   Poseidon(3)   commitment   Poseidon(4)

template MerkleRoot(levels) {
    signal input leaf;
    signal input index;
    signal input siblings[levels];
    signal output root;

    component bits = Num2Bits(levels);
    bits.in <== index;

    component sw[levels];
    component h[levels];
    signal node[levels + 1];
    node[0] <== leaf;
    for (var i = 0; i < levels; i++) {
        sw[i] = Switcher();
        sw[i].sel <== bits.out[i];
        sw[i].L <== node[i];
        sw[i].R <== siblings[i];
        h[i] = Poseidon(2);
        h[i].inputs[0] <== sw[i].outL;
        h[i].inputs[1] <== sw[i].outR;
        node[i + 1] <== h[i].out;
    }
    root <== node[levels];
}

// Spend two notes, create two notes, one asset per transaction.
template Transact(levels, nIn, nOut) {
    signal input root;
    // > 0 deposit, < 0 withdrawal (field-encoded), 0 private transfer
    signal input publicAmount;
    signal input publicAsset;
    signal input extDataHash;
    signal input nullifier[nIn];
    signal input commitment[nOut];

    signal input asset;
    signal input inAmount[nIn];
    signal input inSecret[nIn];
    signal input inBlinding[nIn];
    signal input inIndex[nIn];
    signal input inSiblings[nIn][levels];

    signal input outAmount[nOut];
    signal input outOwner[nOut];
    signal input outBlinding[nOut];

    // The asset is only revealed when value crosses the pool boundary.
    // When publicAmount is 0 the contract requires publicAsset to be 0.
    publicAmount * (asset - publicAsset) === 0;

    component owner[nIn];
    component inC[nIn];
    component nf[nIn];
    component tree[nIn];
    component rootOk[nIn];
    var sumIn = 0;
    for (var i = 0; i < nIn; i++) {
        owner[i] = Poseidon(1);
        owner[i].inputs[0] <== inSecret[i];

        inC[i] = Poseidon(4);
        inC[i].inputs[0] <== inAmount[i];
        inC[i].inputs[1] <== asset;
        inC[i].inputs[2] <== owner[i].out;
        inC[i].inputs[3] <== inBlinding[i];

        // The leaf index is in the nullifier, so equal commitments stay spendable.
        nf[i] = Poseidon(3);
        nf[i].inputs[0] <== inSecret[i];
        nf[i].inputs[1] <== inC[i].out;
        nf[i].inputs[2] <== inIndex[i];
        nf[i].out === nullifier[i];

        tree[i] = MerkleRoot(levels);
        tree[i].leaf <== inC[i].out;
        tree[i].index <== inIndex[i];
        for (var j = 0; j < levels; j++) tree[i].siblings[j] <== inSiblings[i][j];

        // Zero-value inputs are padding and may skip the membership check.
        rootOk[i] = ForceEqualIfEnabled();
        rootOk[i].enabled <== inAmount[i];
        rootOk[i].in[0] <== tree[i].root;
        rootOk[i].in[1] <== root;
        sumIn += inAmount[i];
    }

    component outC[nOut];
    component range[nOut];
    var sumOut = 0;
    for (var i = 0; i < nOut; i++) {
        range[i] = Num2Bits(120);
        range[i].in <== outAmount[i];

        outC[i] = Poseidon(4);
        outC[i].inputs[0] <== outAmount[i];
        outC[i].inputs[1] <== asset;
        outC[i].inputs[2] <== outOwner[i];
        outC[i].inputs[3] <== outBlinding[i];
        outC[i].out === commitment[i];
        sumOut += outAmount[i];
    }

    sumIn + publicAmount === sumOut;

    // Binds recipient, relayer, fee and ciphertexts to the proof.
    signal extSquare;
    extSquare <== extDataHash * extDataHash;
}

component main {public [root, publicAmount, publicAsset, extDataHash, nullifier, commitment]} = Transact(32, 2, 2);
