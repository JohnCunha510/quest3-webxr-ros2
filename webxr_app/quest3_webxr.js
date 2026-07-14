// Quest 3 WebXR ROS2 Integration
class Quest3WebXRROS2 {
    constructor() {
        this.xrSession = null;
        this.xrReferenceSpace = null;
        this.gl = null;
        this.canvas = null;
        this.animationId = null;
        this.websocket = null;
        this.controllers = [];
        this.handComands = false;
        this.controllerData = {
            headset: { position: null, rotation: null },
            left: { position: null, rotation: null, buttons: {} },
            right: { position: null, rotation: null, buttons: {} }
        };
        
        // Quest 3 specific button mapping
        this.buttonMapping = {
            trigger: 0,    // Index trigger
            grip: 1,       // Grip button
            menu: 2,       // Menu button
            thumbstick: 3, // Thumbstick click
            a: 4,          // A button (right controller)
            b: 5,          // B button (right controller)
            x: 4,          // X button (left controller)
            y: 5           // Y button (left controller)
        };
        
        this.init();
    }
    
    init() {
        this.log('Initializing Quest 3 WebXR ROS2 Integration...');
        
        // Get canvas and setup WebGL context
        this.canvas = document.getElementById('xr-canvas');
        this.setupWebGL();
        this.initVideoPlane();
        this.initAuxVideoPlane();
        
        // Check WebXR support
        this.checkWebXRSupport();
        
        // Set up WebSocket connections
        this.setupControlSocket();
        this.setupVideoSocket();
        this.setupAuxVideoSocket();
        
        // Set up event listeners
        document.getElementById('enter-vr-btn').addEventListener('click', () => this.enterVR());
        document.getElementById('exit-vr-btn').addEventListener('click', () => this.exitVR());
    }
    
    log(message) {
        const logEl = document.getElementById('log-output');
        const timestamp = new Date().toLocaleTimeString();
        logEl.innerHTML += `<div>[${timestamp}] ${message}</div>`;
        logEl.scrollTop = logEl.scrollHeight;
        console.log('[Quest3 WebXR]', message);
    }
    
    setupWebGL() {
        this.log('Setting up WebGL context...');
        
        try {
            // Create WebGL context with xrCompatible flag and alpha support
            this.gl = this.canvas.getContext('webgl2', { 
                xrCompatible: true,
                antialias: true,
                depth: true,
                alpha: true,
                premultipliedAlpha: false
            });
            
            if (!this.gl) {
                this.log('ERROR: WebGL context creation failed');
                document.getElementById('webgl-status').className = 'status error';
                document.getElementById('webgl-status-text').textContent = 'Failed';
                return;
            }
            
            this.log('SUCCESS: WebGL context created with xrCompatible flag');
            document.getElementById('webgl-status').className = 'status success';
            document.getElementById('webgl-status-text').textContent = 'Ready';
            
            // Set canvas size
            this.canvas.width = this.canvas.clientWidth;
            this.canvas.height = this.canvas.clientHeight;
            
            // Basic WebGL setup for transparency
            this.gl.clearColor(0.0, 0.0, 0.0, 0.0); // Transparent background
            this.gl.enable(this.gl.DEPTH_TEST);
            this.gl.enable(this.gl.BLEND);
            this.gl.blendFunc(this.gl.SRC_ALPHA, this.gl.ONE_MINUS_SRC_ALPHA);
            
        } catch (error) {
            this.log('ERROR: WebGL setup failed: ' + error.message);
            document.getElementById('webgl-status').className = 'status error';
            document.getElementById('webgl-status-text').textContent = 'Failed';
        }
    }

    initVideoPlane() {
        const gl = this.gl;

        // 1. Create Texture
        this.videoTexture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, this.videoTexture);

        gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            gl.RGBA,
            1,
            1,
            0,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            new Uint8Array([0, 0, 255, 0])
        );

        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);


        // 2. Shaders
        const vsSource = `
            attribute vec3 aPosition;      // Quad corner (-1 to 1)
            attribute vec2 aTexCoord;
            uniform mat4 uViewMatrix;      // Provided by WebXR for CURRENT eye
            uniform mat4 uProjectionMatrix; // Provided by WebXR for CURRENT eye
            varying vec2 vTexCoord;

            void main() {
                vec4 pos = vec4(aPosition.x, aPosition.y, aPosition.z, 1.0);
                
                // Transform through View -> Projection
                gl_Position = uProjectionMatrix * uViewMatrix * pos;
                
                vTexCoord = aTexCoord;
            }
        `;

        const fsSource = `
            precision mediump float;
            varying vec2 vTexCoord;
            uniform sampler2D uTexture;

            void main() {
                gl_FragColor = texture2D(uTexture, vTexCoord);
            }
        `;

        const compileShader = (type, source) => {
            const shader = gl.createShader(type);
            gl.shaderSource(shader, source);
            gl.compileShader(shader);
            if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
                console.error("Shader compile error:", gl.getShaderInfoLog(shader));
            }
            return shader;
        };

        const vs = compileShader(gl.VERTEX_SHADER, vsSource);
        const fs = compileShader(gl.FRAGMENT_SHADER, fsSource);

        this.program = gl.createProgram();
        gl.attachShader(this.program, vs);
        gl.attachShader(this.program, fs);
        gl.linkProgram(this.program);

         if (!gl.getProgramParameter(this.program, gl.LINK_STATUS)) {
            console.error("Program link error:", gl.getProgramInfoLog(this.program));
        }

        // Get Uniform Locations
        this.uViewLoc = gl.getUniformLocation(this.program, "uViewMatrix");
        this.uProjLoc = gl.getUniformLocation(this.program, "uProjectionMatrix");

        // 3. Geometry (Quad covering full screen roughly, adjusted by aspect ratio later if needed)
        // We'll stick to normalized coords (-0.5 to 0.5) so it fits in the view frustum
        const depth = -2.5;
        const size = 2.0;
        const vertices = new Float32Array([
            -1.0*size, 0.50*size, depth,   0.0, 0.0,
            -1.0*size, -0.75*size, depth,  0.0, 1.0,
            1.0*size, -0.75*size, depth,   1.0, 1.0,
            
            -1.0*size, 0.50*size, depth,   0.0, 0.0,
            1.0*size, 0.50*size, depth,    1.0, 0.0,
            1.0*size, -0.75*size, depth,   1.0, 1.0
        ]);

        this.positionBuffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);

        // Store attrib locations
        this.aPosLoc = gl.getAttribLocation(this.program, "aPosition");
        this.aUvLoc = gl.getAttribLocation(this.program, "aTexCoord");
    }

    initAuxVideoPlane() {
        const gl = this.gl;

        // 1. Create Texture
        this.auxVideoTexture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, this.auxVideoTexture);

        gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            gl.RGBA,
            1,
            1,
            0,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            new Uint8Array([255, 0, 255, 0])
        );

        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

        const value1 = 1.2;
        const vertices = new Float32Array([
            -1.0, -0.55+value1, -0.8,  0.0, 0.0,
            -1.0, -1.0+value1, -0.8,   0.0, 1.0,
            -0.4, -1.0+value1, -1.0,   1.0, 1.0,
            
            -1.0, -0.55+value1, -0.8,  0.0, 0.0,
            -0.4, -0.55+value1, -1.0,  1.0, 0.0,
            -0.4, -1.0+value1, -1.0,   1.0, 1.0
        ]);

        this.auxPositionBuffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this.auxPositionBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    }
    
    checkWebXRSupport() {
        this.log('Checking WebXR support...');
        
        const statusEl = document.getElementById('webxr-status');
        const statusText = document.getElementById('webxr-status-text');
        
        if (!navigator.xr) {
            statusEl.className = 'status error';
            statusText.textContent = 'WebXR not supported';
            this.log('ERROR: WebXR not supported in this browser');
            return;
        }
        
        this.log('WebXR API is available');
        
        // Check for immersive-ar support
        navigator.xr.isSessionSupported('immersive-ar').then((supported) => {
            if (supported) {
                statusEl.className = 'status success';
                statusText.textContent = 'WebXR supported';
                document.getElementById('enter-vr-btn').disabled = false;
                this.log('SUCCESS: WebXR immersive-ar supported');
            } else {
                statusEl.className = 'status error';
                statusText.textContent = 'WebXR not supported';
                this.log('ERROR: WebXR immersive-ar not supported');
            }
        }).catch((error) => {
            statusEl.className = 'status error';
            statusText.textContent = 'WebXR check failed';
            this.log('ERROR: WebXR check failed: ' + error.message);
        });
    }
    
    setupControlSocket() {
        this.log('Setting up Control WebSocket connection...');
        
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const port = window.location.protocol === 'https:' ? '8444' : '8080';
        const wsUrl = `${protocol}//${window.location.hostname}:${port}`;
        
        this.controlSocket = new WebSocket(wsUrl);
        
        this.controlSocket.onopen = () => {
            this.log('SUCCESS: Control WebSocket connected');
            document.getElementById('ws-ctl-status').textContent = 'Connected';
            document.getElementById('connection-status-control').className = 'status success';
        };
        
        this.controlSocket.onclose = () => {
            this.log('Control WebSocket disconnected');
            document.getElementById('ws-ctl-status').textContent = 'Disconnected';
            document.getElementById('connection-status-control').className = 'status error';
        };
        
        this.controlSocket.onerror = (error) => {
            this.log('ERROR: Control WebSocket error: ' + error);
            document.getElementById('ws-ctl-status').textContent = 'Error';
            document.getElementById('connection-status-control').className = 'status error';
        };
        
        this.controlSocket.onmessage = (event) => {
            this.log('Received: ' + event.data);
        };
    }
    
    setupVideoSocket() {
        this.log('Setting up Video WebSocket connection...');
        
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const port = window.location.protocol === 'https:' ? '8445' : '8081';
        const wsUrl = `${protocol}//${window.location.hostname}:${port}`;
        
        this.videoSocket = new WebSocket(wsUrl);
        
        this.videoSocket.onopen = () => {
            this.log('SUCCESS: Video WebSocket connected');
            document.getElementById('ws-str-status').textContent = 'Connected';
            document.getElementById('connection-status-video').className = 'status success';
        };
        
        this.videoSocket.onclose = () => {
            this.log('Video WebSocket disconnected');
            document.getElementById('ws-str-status').textContent = 'Disconnected';
            document.getElementById('connection-status-video').className = 'status error';
        };
        
        this.videoSocket.onerror = (error) => {
            this.log('ERROR: Video WebSocket error: ' + error);
            document.getElementById('ws-str-status').textContent = 'Error';
            document.getElementById('connection-status-video').className = 'status error';
        };
        
        this.videoSocket.binaryType = "arraybuffer";

        this.videoSocket.onmessage = async (event) => {
            const blob = new Blob([event.data], { type: "image/jpeg" });
            
            this.latestBitmap = await createImageBitmap(blob);

            // 2. Manage DOM Preview
            const img = document.getElementById('camera-feed');
            
            if (img) {
                // CRITICAL: Revoke the PREVIOUS URL immediately before creating a new one
                if (this.lastObjectUrl) {
                    try {
                        URL.revokeObjectURL(this.lastObjectUrl);
                    } catch (e) {
                        console.warn("Failed to revoke old URL:", e);
                    }
                }

                // Create new URL
                const objectUrl = URL.createObjectURL(blob);
                
                // Store it for next time
                this.lastObjectUrl = objectUrl;

                // Assign to image
                img.src = objectUrl;
                
                // OPTIONAL: Clean up on load just in case, though we do it proactively now
                img.onload = () => {
                    // We rely on the proactive cleanup above, but this is a safety net
                    // If you want to be extra safe, you could set it here too, 
                    // but the proactive method is better for speed.
                };
            }
            
            // Note: Do NOT revoke the current URL here! It's still needed by the <img> tag.
            // We wait until the NEXT message arrives to revoke THIS one.
        };
    }

    setupAuxVideoSocket() {
        this.log('Setting up Aux Video WebSocket connection...');
        
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const port = window.location.protocol === 'https:' ? '8446' : '8082';
        const wsUrl = `${protocol}//${window.location.hostname}:${port}`;
        
        this.auxVideoSocket = new WebSocket(wsUrl);
        
        this.auxVideoSocket.onopen = () => {
            this.log('SUCCESS: Aux Video WebSocket connected');
            document.getElementById('ws-aux-str-status').textContent = 'Connected';
            document.getElementById('connection-status-video-aux').className = 'status success';
        };
        
        this.auxVideoSocket.onclose = () => {
            this.log('Aux Video WebSocket disconnected');
            document.getElementById('ws-aux-str-status').textContent = 'Disconnected';
            document.getElementById('connection-status-video-aux').className = 'status error';
        };
        
        this.auxVideoSocket.onerror = (error) => {
            this.log('ERROR: Aux Video WebSocket error: ' + error);
            document.getElementById('ws-aux-str-status').textContent = 'Error';
            document.getElementById('connection-status-video-aux').className = 'status error';
        };
        
        this.auxVideoSocket.binaryType = "arraybuffer";

        this.auxVideoSocket.onmessage = async (event) => {
            const blob = new Blob([event.data], { type: "image/jpeg" });
            
            this.auxLatestBitmap = await createImageBitmap(blob);

            // 2. Manage DOM Preview
            const img = document.getElementById('camera-feed-aux');
            
            if (img) {
                // CRITICAL: Revoke the PREVIOUS URL immediately before creating a new one
                if (this.auxLastObjectUrl) {
                    try {
                        URL.revokeObjectURL(this.auxLastObjectUrl);
                    } catch (e) {
                        console.warn("Failed to revoke old URL:", e);
                    }
                }

                // Create new URL
                const objectUrl = URL.createObjectURL(blob);
                
                // Store it for next time
                this.auxLastObjectUrl = objectUrl;

                // Assign to image
                img.src = objectUrl;
                
                // OPTIONAL: Clean up on load just in case, though we do it proactively now
                img.onload = () => {
                    // We rely on the proactive cleanup above, but this is a safety net
                    // If you want to be extra safe, you could set it here too, 
                    // but the proactive method is better for speed.
                };
            }
            
            // Note: Do NOT revoke the current URL here! It's still needed by the <img> tag.
            // We wait until the NEXT message arrives to revoke THIS one.
        };
    }

    async enterVR() {
        try {
            this.log('Attempting to enter VR...');
            
            if (!this.gl) {
                throw new Error('WebGL context not available');
            }
            
            // Request XR session with Quest 3 specific features
            this.xrSession = await navigator.xr.requestSession('immersive-ar', {
                requiredFeatures: ['local-floor'],
                optionalFeatures: ['hand-tracking']
            });
            
            this.log('SUCCESS: XR session created');
            
            // Set up XR session
            this.xrSession.addEventListener('end', () => this.onXRSessionEnd());
            
            // Create XR WebGL layer with transparency support for passthrough
            const xrWebGLLayer = new XRWebGLLayer(this.xrSession, this.gl, {
                alpha: true,
                antialias: true,
                depth: true,
                stencil: false,
                ignoreDepthValues: false
            });
            this.xrSession.updateRenderState({ baseLayer: xrWebGLLayer });
            
            this.log('SUCCESS: XR WebGL layer created');
            
            // Request reference space
            this.xrReferenceSpace = await this.xrSession.requestReferenceSpace('local-floor');
            this.log('SUCCESS: Reference space created');
            
            // Update UI
            document.getElementById('enter-vr-btn').disabled = true;
            document.getElementById('exit-vr-btn').disabled = false;
            
            // Update status
            document.getElementById('session-status').className = 'status success';
            document.getElementById('session-status-text').textContent = 'Active';
            
            this.log('SUCCESS: VR session started successfully!');
            
            // Start render loop
            this.startRenderLoop();
            
        } catch (error) {
            this.log('ERROR: Failed to enter VR: ' + error.message);
            this.log('Error details: ' + JSON.stringify(error));
            alert('Failed to enter VR: ' + error.message);
        }
    }
    
    startRenderLoop() {
        const renderLoop = (time, frame) => {
            if (this.xrSession) {
                const session = frame.session;
                const gl = this.gl;
                
                // Get viewer pose
                const pose = frame.getViewerPose(this.xrReferenceSpace);
                
                if (pose) {
                    gl.bindFramebuffer(gl.FRAMEBUFFER, session.renderState.baseLayer.framebuffer);
                    gl.clearColor(0, 0, 0, 0);
                    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
                    gl.enable(gl.DEPTH_TEST);

                    gl.useProgram(this.program);

                    if (this.latestBitmap) {
                        const gl = this.gl;
                        
                        gl.bindTexture(gl.TEXTURE_2D, this.videoTexture);
                        
                        gl.texImage2D(
                            gl.TEXTURE_2D,
                            0,
                            gl.RGBA,
                            gl.RGBA,
                            gl.UNSIGNED_BYTE,
                            this.latestBitmap
                        );
                        
                        this.latestBitmap.close(); // Free memory
                        this.latestBitmap = null;
                        
                    }

                    if (this.auxLatestBitmap) {
                        const gl = this.gl;
                        
                        gl.bindTexture(gl.TEXTURE_2D, this.auxVideoTexture);
                        
                        gl.texImage2D(
                            gl.TEXTURE_2D,
                            0,
                            gl.RGBA,
                            gl.RGBA,
                            gl.UNSIGNED_BYTE,
                            this.auxLatestBitmap
                        );
                        
                        this.auxLatestBitmap.close(); // Free memory
                        this.auxLatestBitmap = null;


                        
                    }

                    for (const view of pose.views) {
                        const viewport = session.renderState.baseLayer.getViewport(view);
                        gl.viewport(viewport.x, viewport.y, viewport.width, viewport.height);

                        gl.uniformMatrix4fv(this.uViewLoc, false, new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]));
                        gl.uniformMatrix4fv(this.uProjLoc, false, view.projectionMatrix);
                        
                        // BIND GEOMETRY main screen
                        gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
                        gl.enableVertexAttribArray(this.aPosLoc);
                        gl.vertexAttribPointer(this.aPosLoc, 3, gl.FLOAT, false, 5 * Float32Array.BYTES_PER_ELEMENT, 0);
                        gl.enableVertexAttribArray(this.aUvLoc);
                        gl.vertexAttribPointer(this.aUvLoc, 2, gl.FLOAT, false, 5 * Float32Array.BYTES_PER_ELEMENT, 3 * Float32Array.BYTES_PER_ELEMENT);
                        
                        gl.activeTexture(gl.TEXTURE0);
                        gl.bindTexture(gl.TEXTURE_2D, this.videoTexture);
                        gl.drawArrays(gl.TRIANGLES, 0, 6);
                        

                        gl.uniformMatrix4fv(this.uViewLoc, false, view.transform.inverse.matrix);
                        gl.uniformMatrix4fv(this.uProjLoc, false, view.projectionMatrix);

                        // BIND GEOMETRY aux screen
                        gl.bindBuffer(gl.ARRAY_BUFFER, this.auxPositionBuffer);
                        gl.enableVertexAttribArray(this.aPosLoc);
                        gl.vertexAttribPointer(this.aPosLoc, 3, gl.FLOAT, false, 5 * Float32Array.BYTES_PER_ELEMENT, 0);
                    
                        gl.bindTexture(gl.TEXTURE_2D, this.auxVideoTexture);
                        
                        gl.drawArrays(gl.TRIANGLES, 0, 6);
                    }

                    this.updateQuest3Data(frame);
                }
                
                // Continue the render loop
                session.requestAnimationFrame(renderLoop);
            }
        };
        
        this.xrSession.requestAnimationFrame(renderLoop);
        this.log('Render loop started');
    }
    
    updateQuest3Data(frame) {
        // Get input sources (controllers)
        const inputSources = frame.session.inputSources;
        
        // Get headset pose (viewer pose) for world coordinates
        const viewerPose = frame.getViewerPose(this.xrReferenceSpace);
        if (viewerPose) {
            const headsetTransform = viewerPose.transform;
            this.controllerData.headset = {
                position: {
                    x: headsetTransform.position.x,
                    y: headsetTransform.position.y,
                    z: headsetTransform.position.z
                },
                rotation: {
                    x: headsetTransform.orientation.x,
                    y: headsetTransform.orientation.y,
                    z: headsetTransform.orientation.z,
                    w: headsetTransform.orientation.w
                }
            };
            
            // Update headset status
            document.getElementById('headset-status').textContent = 'Active';
        }
        
        // Process controllers
        for (let i = 0; i < inputSources.length; i++) {
            const inputSource = inputSources[i];
            const hand = inputSource.handedness; // 'left' or 'right'
            
            if (hand === 'left' || hand === 'right') {
                // Update controller status
                document.getElementById(`${hand}-status`).textContent = 'Active';
                
                // Always get button data, regardless of pose availability
                const buttons = this.getControllerButtons(inputSource, hand);
                
                try {

                    // Get wristPose
                    const wristSpace = inputSource.hand.get('wrist');
                    const wristPose = frame.getJointPose(wristSpace, this.xrReferenceSpace);
                                        
                     // Get thumb-tip
                    const thumbSpace = inputSource.hand.get('thumb-tip');
                    const thumbPose = frame.getJointPose(thumbSpace, this.xrReferenceSpace);
                    
                    // Get indexPose
                    const indexSpace = inputSource.hand.get('index-finger-tip');
                    const indexPose = frame.getJointPose(indexSpace, this.xrReferenceSpace);
                    
                    // Get middlePose
                    const middleSpace = inputSource.hand.get('middle-finger-tip');
                    const middlePose = frame.getJointPose(middleSpace, this.xrReferenceSpace);
                    
                    // Get ringPose
                    const ringSpace = inputSource.hand.get('ring-finger-tip');
                    const ringPose = frame.getJointPose(ringSpace, this.xrReferenceSpace);
                    
                    // Get pinkyPose
                    const pinkySpace = inputSource.hand.get('pinky-finger-tip');
                    const pinkyPose = frame.getJointPose(pinkySpace, this.xrReferenceSpace);
                    
                    // Calculate position relative to headset
                    const worldWristPos = wristPose.transform.position;
                    const worldWristRot = wristPose.transform.orientation;
                    const headsetPos = viewerPose.transform.position;
                    const headsetRot = viewerPose.transform.orientation;
                    const worldThumbPos = thumbPose.transform.position;
                    const worldThumbRot = thumbPose.transform.orientation;
                    const worldIndexPos = indexPose.transform.position;
                    const worldIndexRot = indexPose.transform.orientation;
                    const worldMiddlePos = middlePose.transform.position;
                    const worldMiddleRot = middlePose.transform.orientation;
                    const worldRingPos = ringPose.transform.position;
                    const worldRingRot = ringPose.transform.orientation;
                    const worldPinkyPos = pinkyPose.transform.position;
                    const worldPinkyRot = pinkyPose.transform.orientation;

                    // Calculate relative position (wrist - headset)
                    let translatedPos = {
                        x: worldWristPos.x - headsetPos.x,
                        y: worldWristPos.y - headsetPos.y,
                        z: worldWristPos.z - headsetPos.z
                    };

                    // Apply inverse headset rotation to get headset-relative coordinates
                    const relativeWristPos = this.rotateVectorByQuaternion(translatedPos, this.inverseQuaternion(headsetRot));

                    // Calculate relative orientation (wrist - headset)
                    let inverseRot = this.inverseQuaternion(headsetRot);
                    const relativeWristRot = this.normalizeQuaternion(this.multiplyQuaternions(inverseRot, worldWristRot));


                    // Calculate relative position (thumb - wrist)
                    translatedPos = {
                        x: worldThumbPos.x - worldWristPos.x,
                        y: worldThumbPos.y - worldWristPos.y,
                        z: worldThumbPos.z - worldWristPos.z
                    };

                    // Apply inverse headset rotation to get headset-relative coordinates
                    const relativeThumbPos = this.rotateVectorByQuaternion(translatedPos, this.inverseQuaternion(worldWristRot));

                    // Calculate relative orientation (thumb - wrist)
                    inverseRot = this.inverseQuaternion(worldWristRot);
                    const relativeThumbRot = this.normalizeQuaternion(this.multiplyQuaternions(inverseRot, worldThumbRot));


                    // Calculate relative position (index - wrist)
                    translatedPos = {
                        x: worldIndexPos.x - worldWristPos.x,
                        y: worldIndexPos.y - worldWristPos.y,
                        z: worldIndexPos.z - worldWristPos.z
                    };

                    // Apply inverse headset rotation to get headset-relative coordinates
                    const relativeIndexPos = this.rotateVectorByQuaternion(translatedPos, this.inverseQuaternion(worldWristRot));

                    // Calculate relative orientation (index - wrist)
                    inverseRot = this.inverseQuaternion(worldWristRot);
                    const relativeIndexRot = this.normalizeQuaternion(this.multiplyQuaternions(inverseRot, worldIndexRot));


                    // Calculate relative position (middle - wrist)
                    translatedPos = {
                        x: worldMiddlePos.x - worldWristPos.x,
                        y: worldMiddlePos.y - worldWristPos.y,
                        z: worldMiddlePos.z - worldWristPos.z
                    };

                    // Apply inverse headset rotation to get headset-relative coordinates
                    const relativeMiddlePos = this.rotateVectorByQuaternion(translatedPos, this.inverseQuaternion(worldWristRot));

                    // Calculate relative orientation (middle - wrist)
                    inverseRot = this.inverseQuaternion(worldWristRot);
                    const relativeMiddleRot = this.normalizeQuaternion(this.multiplyQuaternions(inverseRot, worldMiddleRot));


                    // Calculate relative position (ring - wrist)
                    translatedPos = {
                        x: worldRingPos.x - worldWristPos.x,
                        y: worldRingPos.y - worldWristPos.y,
                        z: worldRingPos.z - worldWristPos.z
                    };

                    // Apply inverse headset rotation to get headset-relative coordinates
                    const relativeRingPos = this.rotateVectorByQuaternion(translatedPos, this.inverseQuaternion(worldWristRot));

                    // Calculate relative orientation (ring - wrist)
                    inverseRot = this.inverseQuaternion(worldWristRot);
                    const relativeRingRot = this.normalizeQuaternion(this.multiplyQuaternions(inverseRot, worldRingRot));


                    // Calculate relative position (ring - wrist)
                    translatedPos = {
                        x: worldPinkyPos.x - worldWristPos.x,
                        y: worldPinkyPos.y - worldWristPos.y,
                        z: worldPinkyPos.z - worldWristPos.z
                    };

                    // Apply inverse headset rotation to get headset-relative coordinates
                    const relativePinkyPos = this.rotateVectorByQuaternion(translatedPos, this.inverseQuaternion(worldWristRot));

                    // Calculate relative orientation (ring - wrist)
                    inverseRot = this.inverseQuaternion(worldWristRot);
                    const relativePinkyRot = this.normalizeQuaternion(this.multiplyQuaternions(inverseRot, worldPinkyRot));

                    
                    this.controllerData[hand] = {
                        input: "hands",
                        wrist: {
                            position: relativeWristPos,
                            rotation: {
                                x: relativeWristRot.x,
                                y: relativeWristRot.y,
                                z: relativeWristRot.z,
                                w: relativeWristRot.w
                            },
                        },
                        thumb: {
                            position: relativeThumbPos,
                            rotation: {
                                x: relativeThumbRot.x,
                                y: relativeThumbRot.y,
                                z: relativeThumbRot.z,
                                w: relativeThumbRot.w
                            },
                        },
                        index: {
                            position: relativeIndexPos,
                            rotation: {
                                x: relativeIndexRot.x,
                                y: relativeIndexRot.y,
                                z: relativeIndexRot.z,
                                w: relativeIndexRot.w
                            },
                        },
                        middle: {
                            position: relativeMiddlePos,
                            rotation: {
                                x: relativeMiddleRot.x,
                                y: relativeMiddleRot.y,
                                z: relativeMiddleRot.z,
                                w: relativeMiddleRot.w
                            },
                        },
                        ring: {
                            position: relativeRingPos,
                            rotation: {
                                x: relativeRingRot.x,
                                y: relativeRingRot.y,
                                z: relativeRingRot.z,
                                w: relativeRingRot.w
                            },
                        },
                        pinky: {
                            position: relativePinkyPos,
                            rotation: {
                                x: relativePinkyRot.x,
                                y: relativePinkyRot.y,
                                z: relativePinkyRot.z,
                                w: relativePinkyRot.w
                            },
                        },
                    };

                    this.handComands = true;

                } catch (error) {
                    //this.log(error.message);
                    this.handComands = false;
                }
                
                if (!this.handComands) {
                                            
                    // Get controller pose in world coordinates
                    const gripPose = frame.getPose(inputSource.gripSpace, this.xrReferenceSpace);
                    if (gripPose && viewerPose) {
                        // Calculate position relative to headset
                        const worldPos = gripPose.transform.position;
                        const worldRot = gripPose.transform.orientation;
                        const headsetPos = viewerPose.transform.position;
                        const headsetRot = viewerPose.transform.orientation;
                        
                        // Calculate relative position (controller - headset)
                        const translatedPos = {
                            x: worldPos.x - headsetPos.x,
                            y: worldPos.y - headsetPos.y,
                            z: worldPos.z - headsetPos.z
                        };
                        
                        // Apply inverse headset rotation to get headset-relative coordinates
                        const relativePos = this.rotateVectorByQuaternion(translatedPos, this.inverseQuaternion(headsetRot));

                        // Calculate relative orientation (controller - headset)
                        const headsetRotInverse = this.inverseQuaternion(headsetRot);
                        const relativeRot = this.normalizeQuaternion(this.multiplyQuaternions(headsetRotInverse, worldRot));
                        
                        this.controllerData[hand] = {
                            input: "gamepad",
                            position: relativePos,
                            rotation: {
                                x: relativeRot.x,
                                y: relativeRot.y,
                                z: relativeRot.z,
                                w: relativeRot.w
                            },
                            buttons: buttons
                        };
                    } if (gripPose && viewerPose){
                        
                    }else {
                        // If pose not available, still send button data with default position/rotation
                        this.controllerData[hand] = {
                            input: "gamepad",
                            position: { x: 0, y: 0, z: 0 },
                            rotation: { x: 0, y: 0, z: 0, w: 1 },
                            buttons: buttons
                        };
                    }
                }

                //this.log('hand ' + this.handComands);
                
                // Update UI with controller data
                this.updateControllerUI(hand);
            }
        }
        
        // Send all data to ROS2
        this.sendQuest3Data();
    }
    
    getControllerButtons(inputSource, hand) {
        const buttons = {};
        
        // Debug: Log input source properties (commented out for performance)
        // this.log(`${hand} input source: gamepad=${!!inputSource.gamepad}, targetRayMode=${inputSource.targetRayMode}, handedness=${inputSource.handedness}`);
        
        if (inputSource.gamepad) {
            const gamepad = inputSource.gamepad;
            
            // Quest 3 button mapping
            buttons.trigger = gamepad.buttons[0]?.pressed || false;
            buttons.grip = gamepad.buttons[1]?.pressed || false;
            buttons.menu = gamepad.buttons[2]?.pressed || false;
            buttons.thumbstick = gamepad.buttons[3]?.pressed || false;
            
            // Hand-specific buttons
            if (hand === 'right') {
                buttons.a = gamepad.buttons[4]?.pressed || false;
                buttons.b = gamepad.buttons[5]?.pressed || false;
            } else {
                buttons.x = gamepad.buttons[4]?.pressed || false;
                buttons.y = gamepad.buttons[5]?.pressed || false;
            }
            
            // Thumbstick axes - Quest 3 uses axes[2] and axes[3] for thumbstick
            if (gamepad.axes && gamepad.axes.length >= 4) {
                buttons.thumbstick_x = gamepad.axes[2] || 0.0;
                buttons.thumbstick_y = gamepad.axes[3] || 0.0;
            } else if (gamepad.axes && gamepad.axes.length >= 2) {
                // Fallback to axes[0] and axes[1] if only 2 axes available
                buttons.thumbstick_x = gamepad.axes[0] || 0.0;
                buttons.thumbstick_y = gamepad.axes[1] || 0.0;
            } else {
                buttons.thumbstick_x = 0.0;
                buttons.thumbstick_y = 0.0;
            }
            
            // Debug: Log gamepad info (commented out for performance)
            // if (gamepad.axes) {
            //     this.log(`${hand} controller: ${gamepad.axes.length} axes, values: [${gamepad.axes.join(', ')}]`);
            // } else {
            //     this.log(`${hand} controller: No axes available`);
            // }
            // 
            // // Debug: Log all gamepad properties
            // this.log(`${hand} controller gamepad: buttons=${gamepad.buttons?.length || 0}, axes=${gamepad.axes?.length || 0}`);
        }
        
        return buttons;
    }
    
    updateControllerUI(hand) {
        const pos = this.controllerData[hand].position;
        const buttons = this.controllerData[hand].buttons;
        let statusText;

        if (pos) {
            if (this.handComands) {
                statusText = `hand Pos: (${pos.x.toFixed(2)}, ${pos.y.toFixed(2)}, ${pos.z.toFixed(2)})`;
            } else {
                statusText = `Rel Pos: (${pos.x.toFixed(2)}, ${pos.y.toFixed(2)}, ${pos.z.toFixed(2)})`;
                const buttonText = Object.entries(buttons)
                    .filter(([key, value]) => value && key !== 'thumbstick_x' && key !== 'thumbstick_y')
                    .map(([key, value]) => key)
                    .join(', ');
                
                const fullStatus = buttonText ? `${statusText} | Buttons: ${buttonText}` : statusText;
                document.getElementById(`${hand}-status`).textContent = fullStatus;
            }
        }
    }
    
    sendQuest3Data() {
        if (this.controlSocket && this.controlSocket.readyState === WebSocket.OPEN) {
            const data = {
                type: 'quest3_data',
                timestamp: Date.now(),
                headset: this.controllerData.headset,
                left: this.controllerData.left,
                right: this.controllerData.right
            };
            
            // Debug: Log button data being sent (commented out for performance)
            // if (this.controllerData.left && this.controllerData.left.buttons) {
            //     const leftButtons = Object.entries(this.controllerData.left.buttons)
            //         .filter(([key, value]) => value && key !== 'thumbstick_x' && key !== 'thumbstick_y')
            //         .map(([key, value]) => key);
            //     if (leftButtons.length > 0) {
            //         this.log(`Sending left buttons: ${leftButtons.join(', ')}`);
            //     }
            // }
            // 
            // if (this.controllerData.right && this.controllerData.right.buttons) {
            //     const rightButtons = Object.entries(this.controllerData.right.buttons)
            //         .filter(([key, value]) => value && key !== 'thumbstick_x' && key !== 'thumbstick_y')
            //         .map(([key, value]) => key);
            //     if (rightButtons.length > 0) {
            //         this.log(`Sending right buttons: ${rightButtons.join(', ')}`);
            //     }
            // }
            
            this.controlSocket.send(JSON.stringify(data));
        }
    }
    
    // Helper function to calculate inverse quaternion
    inverseQuaternion(q) {
        return {
            x: -q.x,
            y: -q.y,
            z: -q.z,
            w: q.w
        };
    }
    
    // Helper function to rotate a vector by a quaternion
    rotateVectorByQuaternion(v, q) {
        // Convert vector to quaternion (w=0)
        const vQuat = { x: v.x, y: v.y, z: v.z, w: 0 };
        
        // q * v * q^-1
        const qInverse = this.inverseQuaternion(q);
        const result = this.multiplyQuaternions(
            this.multiplyQuaternions(q, vQuat),
            qInverse
        );
        
        return {
            x: result.x,
            y: result.y,
            z: result.z
        };
    }
    
    // Helper function to multiply two quaternions
    multiplyQuaternions(q1, q2) {
        return {
            x: q1.w * q2.x + q1.x * q2.w + q1.y * q2.z - q1.z * q2.y,
            y: q1.w * q2.y - q1.x * q2.z + q1.y * q2.w + q1.z * q2.x,
            z: q1.w * q2.z + q1.x * q2.y - q1.y * q2.x + q1.z * q2.w,
            w: q1.w * q2.w - q1.x * q2.x - q1.y * q2.y - q1.z * q2.z
        };
    }

    // Helper function to normalize a quaternion
    normalizeQuaternion(q) {
        const len = Math.sqrt(q.x*q.x + q.y*q.y + q.z*q.z + q.w*q.w);
        return { x: q.x/len, y: q.y/len, z: q.z/len, w: q.w/len };
    }
    
    exitVR() {
        if (this.xrSession) {
            this.log('Exiting VR...');
            this.xrSession.end();
        }
    }
    
    onXRSessionEnd() {
        this.log('XR session ended');
        this.xrSession = null;
        this.xrReferenceSpace = null;
        
        // Update UI
        document.getElementById('enter-vr-btn').disabled = false;
        document.getElementById('exit-vr-btn').disabled = true;
        
        // Update status
        document.getElementById('session-status').className = 'status';
        document.getElementById('session-status-text').textContent = 'None';
        
        // Reset controller status
        document.getElementById('headset-status').textContent = 'Not detected';
        document.getElementById('left-status').textContent = 'Not detected';
        document.getElementById('right-status').textContent = 'Not detected';
        
        // Clear canvas with transparent background
        if (this.gl) {
            this.gl.clearColor(0.0, 0.0, 0.0, 0.0);
            this.gl.clear(this.gl.COLOR_BUFFER_BIT);
        }
    }
}

// Initialize when page loads
window.addEventListener('load', () => {
    new Quest3WebXRROS2();
});
