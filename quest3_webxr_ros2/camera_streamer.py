#!/usr/bin/env python3
"""
Camera Streamer Node
Subscribes to /webcam_image, compresses it, and streams to WebSocket clients on port 8081.
"""

import rclpy
from rclpy.node import Node
from sensor_msgs.msg import Image
from cv_bridge import CvBridge
from ament_index_python.packages import get_package_share_directory
import cv2
import websockets
import ssl
from pathlib import Path
import asyncio
import threading
import json
import logging
import base64
import time

logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(levelname)s - %(message)s')
logger = logging.getLogger(__name__)

class CameraStreamerNode(Node):
    def __init__(self):
        super().__init__('camera_streamer_node')
        
        # Configuration
        self.topic_name = self.declare_parameter('camera_topic', '/webcam_image').value
        self.ws_port = self.declare_parameter('ws_port', 8081).value
        #self.wss_port = self.declare_parameter('wss_port', 8445).value
        self.quality = self.declare_parameter('jpeg_quality', 85).value
        self.max_fps = self.declare_parameter('stream_fps', 15).value
        
        # State
        self._clients = set()
        self.bridge = CvBridge()
        self.last_frame_time = 0.0
        self.lock = threading.Lock()
        self.loop = None  # Initialize loop reference
        
        # ROS Subscription
        self.subscription = self.create_subscription(
            Image,
            self.topic_name,
            self.image_callback,
            10
        )
        self.get_logger().info(f"Subscribed to {self.topic_name}. Streaming on port {self.ws_port}")
        
        # Start WebSocket Server in Background Thread
        self.ws_thread = threading.Thread(target=self.run_websocket_server, daemon=True)
        self.ws_thread.start()

    def run_websocket_server(self):
        """Runs the asyncio event loop in a separate thread for Video Streaming (WSS)"""
        # 1. Create a new event loop for this thread
        self.loop = asyncio.new_event_loop()
        asyncio.set_event_loop(self.loop)
        
        # 2. Setup SSL Context (Same as your control node)
        ssl_context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        try:
            pkg_share = get_package_share_directory('quest3_webxr_ros2')
            cert_path = Path(pkg_share) / 'webxr_app' / 'cert.pem'
            key_path = Path(pkg_share) / 'webxr_app' / 'key.pem'
        except Exception:
            pkg_dir = Path(__file__).parent
            cert_path = pkg_dir / 'webxr_app' / 'cert.pem'
            key_path = pkg_dir / 'webxr_app' / 'key.pem'

        if cert_path.exists() and key_path.exists():
            ssl_context.load_cert_chain(str(cert_path), str(key_path))
            logger.info(f"SSL Certificates loaded. Starting WSS on port {self.ws_port}")
        else:
            logger.warning(f"SSL certificates NOT found. Starting insecure WS.")
            ssl_context = None

        # 3. Define the Handler (SIMPLIFIED for Video Only)
        async def handler(websocket):
            """Handle WebSocket connection: Just track connection, don't read messages."""
            client_addr = f"{websocket.remote_address[0]}:{websocket.remote_address[1]}"
            logger.info(f"Video Client connected: {client_addr}")
            
            # Add to clients set
            async with self.lock:
                self._clients.add(websocket)
            
            try:
                # We DO NOT read messages here. We only wait for the connection to close.
                # If we try to read, and the client doesn't send anything, we hang.
                await websocket.wait_closed()
            except websockets.exceptions.ConnectionClosed:
                pass
            except Exception as e:
                logger.error(f"Video client error: {e}")
            finally:
                # Remove from clients set
                async with self.lock:
                    self._clients.discard(websocket)
                logger.info(f"Video Client disconnected: {client_addr}")

        # 4. Start the server
        try:
            if ssl_context:
                # Use the configured port (8081)
                self.loop.run_until_complete(websockets.serve(
                    handler, 
                    "0.0.0.0", 
                    self.ws_port, 
                    ssl=ssl_context,
                    ping_interval=20, # Keepalive
                    ping_timeout=20
                ))
            else:
                self.loop.run_until_complete(websockets.serve(
                    handler, 
                    "0.0.0.0", 
                    self.ws_port,
                    ping_interval=20,
                    ping_timeout=20
                ))
        except Exception as e:
            logger.error(f"WebSocket server error: {e}")
        finally:
            self.loop.close()

    

    async def _broadcast(self, payload):
        """Coroutine to send data to all clients"""
        dead_clients = []
        async with self.lock:
            for client in self._clients:
                try:
                    await client.send(payload)
                except Exception:
                    dead_clients.append(client)
            
            for dead in dead_clients:
                self._clients.discard(dead)

    def image_callback(self, msg):
        """Callback from ROS. Compresses and broadcasts to WebSocket clients."""
        current_time = time.time()
        
        # Rate Limiting
        if current_time - self.last_frame_time < (1.0 / self.max_fps):
            return
        self.last_frame_time = current_time

        try:
            # Convert ROS Image to OpenCV
            cv_image = self.bridge.imgmsg_to_cv2(msg, desired_encoding="bgr8")
            
            # Compress to JPEG
            encode_param = [int(cv2.IMWRITE_JPEG_QUALITY), self.quality]
            _, encoded_img = cv2.imencode('.jpg', cv_image, encode_param)
            jpeg_bytes = encoded_img.tobytes()
            
            # Prepare Payload
            payload = {
                'type': 'video_frame',
                'timestamp': current_time,
                'data': base64.b64encode(jpeg_bytes).decode('ascii'),
                'width': cv_image.shape[1],
                'height': cv_image.shape[0]
            }
            payload_json = json.dumps(payload)

            # Broadcast to all clients
            if self._clients and self.loop:
                # Schedule the broadcast on the stored loop
                # This is the CORRECTED line (using self.loop, not self.loop_ref)
                asyncio.run_coroutine_threadsafe(self._broadcast(payload_json), self.loop)
                
        except Exception as e:
            self.get_logger().error(f"Error processing image: {e}")

def main():
    rclpy.init()
    node = CameraStreamerNode()
    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        pass
    finally:
        node.destroy_node()
        rclpy.shutdown()

if __name__ == '__main__':
    main()