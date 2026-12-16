export namespace main {
	
	export class Device {
	    id: string;
	    number: number;
	    model: string;
	    sizeBytes: number;
	    bus: string;
	    letter: string;
	    fileSystem: string;
	    partitionStyle: string;
	    usedBytes: number;
	    volumeBytes: number;
	    volumeLabel: string;
	    removable: boolean;
	    ejected: boolean;
	
	    static createFrom(source: any = {}) {
	        return new Device(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.number = source["number"];
	        this.model = source["model"];
	        this.sizeBytes = source["sizeBytes"];
	        this.bus = source["bus"];
	        this.letter = source["letter"];
	        this.fileSystem = source["fileSystem"];
	        this.partitionStyle = source["partitionStyle"];
	        this.usedBytes = source["usedBytes"];
	        this.volumeBytes = source["volumeBytes"];
	        this.volumeLabel = source["volumeLabel"];
	        this.removable = source["removable"];
	        this.ejected = source["ejected"];
	    }
	}
	export class FormatOptions {
	    deviceId: string;
	    fileSystem: string;
	    scheme: string;
	    label: string;
	    clusterSize: string;
	    quick: boolean;
	    eject: boolean;
	
	    static createFrom(source: any = {}) {
	        return new FormatOptions(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.deviceId = source["deviceId"];
	        this.fileSystem = source["fileSystem"];
	        this.scheme = source["scheme"];
	        this.label = source["label"];
	        this.clusterSize = source["clusterSize"];
	        this.quick = source["quick"];
	        this.eject = source["eject"];
	    }
	}

}

